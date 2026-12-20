/**
 * Linear-time matching for user-supplied regex patterns (SEC-22).
 *
 * Tenant/eval patterns must never reach `new RegExp`: a pattern like
 * `(a+)+$` against a 28-char string pins the single process for
 * minutes (probe-proven in Wave 17). Instead patterns are compiled
 * to a Thompson NFA and simulated with a state set — O(states x
 * input), no backtracking, catastrophic patterns are just slow-ish
 * linear work. `(a+)+$` vs 10k chars finishes in milliseconds.
 *
 * Supported subset (everything config patterns legitimately need):
 * literals, `.`, character classes (ranges, negation, \d\w\s inside),
 * escapes \d \D \w \W \s \S \n \r \t \f \v \0 \xHH \uHHHH and escaped
 * punctuation, groups `(...)` / `(?:...)`, alternation `|`, anchors
 * `^` `$` `\b` `\B`, quantifiers `* + ? {n} {n,} {n,m}` (lazy suffix
 * accepted, irrelevant for a boolean match).
 * Rejected with a clear error: backreferences, lookaround, named
 * groups, octal escapes, patterns > 500 chars, compiled state count
 * over the cap (bounded-repeat expansion is counted, so `{0,100000}`
 * cannot blow up memory), inputs > 10000 chars.
 */

export class SafeRegexError extends Error {
  constructor(reason) {
    super(reason);
    this.name = "SafeRegexError";
    this.code = "PATTERN_INVALID";
  }
}

export const MAX_PATTERN_LENGTH = 500;
export const MAX_INPUT_LENGTH = 10_000;
const MAX_STATES = 5_000;

const isDigit = (c) => c >= "0" && c <= "9";
const isWord = (c) => /[A-Za-z0-9_]/.test(c);
const isSpace = (c) => /\s/.test(c);
const CLASS_TESTS = {
  d: isDigit, D: (c) => !isDigit(c),
  w: isWord, W: (c) => !isWord(c),
  s: isSpace, S: (c) => !isSpace(c),
};

/** Parse to AST. Node kinds: alt, seq, rep, char(test), assert(kind). */
function parse(pattern) {
  let i = 0;
  const fail = (msg) => { throw new SafeRegexError(`invalid pattern: ${msg} (at ${i})`); };
  const peek = () => pattern[i];

  function parseAlt() {
    const branches = [parseSeq()];
    while (peek() === "|") { i++; branches.push(parseSeq()); }
    return branches.length === 1 ? branches[0] : { kind: "alt", branches };
  }
  function parseSeq() {
    const items = [];
    while (i < pattern.length && peek() !== "|" && peek() !== ")") items.push(parseRep());
    return { kind: "seq", items };
  }
  function parseRep() {
    let atom = parseAtom();
    for (;;) {
      const c = peek();
      let min, max;
      if (c === "*") { min = 0; max = Infinity; i++; }
      else if (c === "+") { min = 1; max = Infinity; i++; }
      else if (c === "?") { min = 0; max = 1; i++; }
      else if (c === "{") {
        const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
        if (!m) break; // literal "{" like JS Annex B
        min = Number(m[1]);
        max = m[2] === undefined ? min : m[3] === "" ? Infinity : Number(m[3]);
        if (max !== Infinity && max < min) fail("quantifier range out of order");
        if (min > 1000 || (max !== Infinity && max > 1000)) fail("quantifier bound too large (max 1000)");
        i += m[0].length;
      } else break;
      if (atom.kind === "assert") fail("quantifier on an assertion");
      if (peek() === "?") i++; // lazy marker: no effect on boolean match
      atom = { kind: "rep", child: atom, min, max };
    }
    return atom;
  }
  function parseAtom() {
    const c = pattern[i++];
    if (c === "(") {
      if (peek() === "?") {
        if (pattern[i + 1] === ":") { i += 2; }
        else fail("lookaround/named groups are not supported in user patterns");
      }
      const inner = parseAlt();
      if (peek() !== ")") fail("unterminated group");
      i++;
      return inner;
    }
    if (c === "[") return parseClass();
    if (c === ".") return { kind: "char", test: (ch) => ch !== "\n" && ch !== "\r" && ch !== "\u2028" && ch !== "\u2029" };
    if (c === "^") return { kind: "assert", assert: "start" };
    if (c === "$") return { kind: "assert", assert: "end" };
    if (c === "\\") return parseEscape(false);
    if (c === "*" || c === "+" || c === "?") fail(`quantifier without a target`);
    return { kind: "char", test: (ch) => ch === c };
  }
  function parseEscape(inClass) {
    const c = pattern[i++];
    if (c === undefined) fail("trailing backslash");
    if (CLASS_TESTS[c]) return { kind: "char", test: CLASS_TESTS[c] };
    if (!inClass && (c === "b" || c === "B")) return { kind: "assert", assert: c === "b" ? "wordBoundary" : "notWordBoundary" };
    if (c === "b" && inClass) return { kind: "char", test: (ch) => ch === "\b" };
    const simple = { n: "\n", r: "\r", t: "\t", f: "\f", v: "\v", 0: "\0" };
    if (simple[c] !== undefined) return { kind: "char", test: (ch) => ch === simple[c] };
    if (c === "x" || c === "u") {
      const len = c === "x" ? 2 : 4;
      const hex = pattern.slice(i, i + len);
      if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) fail(`bad \\${c} escape`);
      i += len;
      const ch = String.fromCharCode(parseInt(hex, 16));
      return { kind: "char", test: (x) => x === ch };
    }
    if (isDigit(c)) fail("backreferences/octal escapes are not supported in user patterns");
    if (/[A-Za-z]/.test(c)) fail(`unsupported escape \\${c}`);
    return { kind: "char", test: (ch) => ch === c }; // escaped punctuation
  }
  function parseClass() {
    let negated = false;
    if (peek() === "^") { negated = true; i++; }
    const tests = [];
    // JS semantics: [] is an empty class that never matches, [^] any char.
    if (peek() === "]") {
      i++;
      return { kind: "char", test: negated ? () => true : () => false };
    }
    let first = true;
    const readClassChar = () => {
      // Returns {ch} for a single char or {test} for \d-style members.
      if (peek() === "\\") {
        i++;
        const node = parseEscape(true);
        // Single-char escapes produce an equality test; recover the char
        // by probing is unreliable, so track via a marker instead.
        return node;
      }
      return { ch: pattern[i++] };
    };
    while (i < pattern.length && (peek() !== "]" || first)) {
      first = false;
      const lo = readClassChar();
      if (lo.ch !== undefined && peek() === "-" && pattern[i + 1] !== "]" && pattern[i + 1] !== undefined) {
        i++; // consume '-'
        const hi = readClassChar();
        if (hi.ch === undefined) fail("bad character class range");
        if (hi.ch < lo.ch) fail("character class range out of order");
        const [a, b] = [lo.ch, hi.ch];
        tests.push((ch) => ch >= a && ch <= b);
      } else if (lo.ch !== undefined) {
        const a = lo.ch;
        tests.push((ch) => ch === a);
      } else {
        tests.push(lo.test);
      }
    }
    if (peek() !== "]") fail("unterminated character class");
    i++;
    const any = (ch) => tests.some((t) => t(ch));
    return { kind: "char", test: negated ? (ch) => !any(ch) : any };
  }

  const ast = parseAlt();
  if (i < pattern.length) fail(`unexpected ${JSON.stringify(pattern[i])}`);
  return ast;
}

/**
 * Compile AST to NFA fragments. State: { eps: [state], assert: kind|null,
 * assertOut: state|null, charTest, charOut }. Bounded repeats expand by
 * recompiling the child (counted against MAX_STATES).
 */
function compile(ast) {
  let count = 0;
  const state = () => {
    if (++count > MAX_STATES) throw new SafeRegexError("pattern too complex (state cap exceeded)");
    return { eps: [], assert: null, assertOut: null, charTest: null, charOut: null };
  };
  function build(node) {
    switch (node.kind) {
      case "char": {
        const s = state(), e = state();
        s.charTest = node.test; s.charOut = e;
        return { start: s, end: e };
      }
      case "assert": {
        const s = state(), e = state();
        s.assert = node.assert; s.assertOut = e;
        return { start: s, end: e };
      }
      case "seq": {
        if (node.items.length === 0) { const s = state(); return { start: s, end: s }; }
        let frag = build(node.items[0]);
        for (const item of node.items.slice(1)) {
          const next = build(item);
          frag.end.eps.push(next.start);
          frag = { start: frag.start, end: next.end };
        }
        return frag;
      }
      case "alt": {
        const s = state(), e = state();
        for (const branch of node.branches) {
          const f = build(branch);
          s.eps.push(f.start);
          f.end.eps.push(e);
        }
        return { start: s, end: e };
      }
      case "rep": {
        const { child, min, max } = node;
        const s = state();
        let tail = s;
        const append = (f) => { tail.eps.push(f.start); tail = f.end; };
        for (let n = 0; n < min; n++) append(build(child));
        if (max === Infinity) {
          // star over one more copy: tail -> copy -> tail loop, or skip.
          const f = build(child);
          const e = state();
          tail.eps.push(f.start, e);
          f.end.eps.push(f.start, e);
          tail = e;
        } else {
          for (let n = min; n < max; n++) {
            const f = build(child);
            const e = state();
            tail.eps.push(f.start, e); // take this copy or stop here
            f.end.eps.push(e);
            tail = e;
          }
        }
        const e = state();
        tail.eps.push(e);
        return { start: s, end: e };
      }
      default: throw new SafeRegexError(`unknown pattern node ${node.kind}`);
    }
  }
  const frag = build(ast);
  return { start: frag.start, accept: frag.end, stateCount: count };
}

function assertHolds(kind, input, pos) {
  switch (kind) {
    case "start": return pos === 0;
    case "end":
      return pos === input.length ||
        (pos === input.length - 1 && ["\n", "\r", "\u2028", "\u2029"].includes(input[pos]));
    case "wordBoundary":
    case "notWordBoundary": {
      const before = pos > 0 && isWord(input[pos - 1]);
      const after = pos < input.length && isWord(input[pos]);
      return kind === "wordBoundary" ? before !== after : before === after;
    }
    default: return false;
  }
}

const cache = new Map();
const CACHE_MAX = 128;

/**
 * Compile a user pattern once (bounded cache). Returns { test(input),
 * stateCount }. test() is unanchored search like RegExp.test, runs in
 * O(states x input) and refuses inputs over MAX_INPUT_LENGTH.
 */
export function compileSafeRegex(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
    throw new SafeRegexError(`pattern must be a string of 1-${MAX_PATTERN_LENGTH} chars`);
  }
  const hit = cache.get(pattern);
  if (hit) return hit;
  const { start, accept, stateCount } = compile(parse(pattern));
  const compiled = Object.freeze({
    stateCount,
    test(input) {
      if (typeof input !== "string") return false;
      if (input.length > MAX_INPUT_LENGTH) {
        throw new SafeRegexError(`input too long to match (max ${MAX_INPUT_LENGTH} chars)`);
      }
      // Epsilon/assertion closure at a position, iterative (no recursion).
      const closure = (seeds, pos, into) => {
        const stack = [...seeds];
        while (stack.length) {
          const s = stack.pop();
          if (into.has(s)) continue;
          into.add(s);
          for (const t of s.eps) stack.push(t);
          if (s.assert && assertHolds(s.assert, input, pos)) stack.push(s.assertOut);
        }
        return into;
      };
      let current = new Set();
      for (let pos = 0; pos <= input.length; pos++) {
        closure([start], pos, current); // unanchored: may start anywhere
        if (current.has(accept)) return true;
        if (pos === input.length) break;
        const ch = input[pos];
        const next = new Set();
        for (const s of current) {
          if (s.charTest && s.charTest(ch)) closure([s.charOut], pos + 1, next);
        }
        current = next;
      }
      return false;
    },
  });
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(pattern, compiled);
  return compiled;
}

/** Convenience: boolean match; invalid pattern throws SafeRegexError. */
export function safeRegexTest(pattern, input) {
  return compileSafeRegex(pattern).test(input);
}
