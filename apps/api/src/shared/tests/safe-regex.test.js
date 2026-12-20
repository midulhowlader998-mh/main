import { test } from "node:test";
import assert from "node:assert/strict";
import { compileSafeRegex, safeRegexTest, SafeRegexError } from "../safe-regex.js";
import { validateConfig, validateFieldDefs } from "../../modules/automation/schema.js";
import { resolveTemplates, validateTemplates } from "../../modules/automation/expressions.js";
import { runEval } from "../../modules/ai/eval.js";
import { redact } from "../../modules/audit/redaction.js";

test("SEC-22: catastrophic patterns finish in linear time", () => {
  const started = Date.now();
  // Wave 17 probe: this exact shape hung native RegExp >30s at 28 chars.
  assert.equal(safeRegexTest("(a+)+$", `${"a".repeat(28)}!`), false);
  assert.equal(safeRegexTest("(a+)+$", `${"a".repeat(5000)}!`), false);
  assert.equal(safeRegexTest("(a|aa)+$", `${"a".repeat(5000)}!`), false);
  assert.equal(safeRegexTest("(a*)*$", "a".repeat(5000)), true);
  assert.equal(safeRegexTest("^([a-zA-Z]+)*$", `${"abc".repeat(1000)}!`), false);
  assert.ok(Date.now() - started < 5000, "must not backtrack");
});

test("SEC-22: normal pattern semantics preserved", () => {
  const cases = [
    ["^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$", "a.b_c.d", true],
    ["^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$", "a..b", false],
    ["^[a-z][a-zA-Z0-9_]{0,63}$", "abc_1", true],
    ["^[a-z][a-zA-Z0-9_]{0,63}$", "1abc", false],
    ["x{2,3}", "axxxb", true],
    ["x{2,3}$", "axxxx", true],
    ["^x{2,3}$", "xxxx", false],
    ["[^0-9]+", "abc", true],
    ["\\bword\\b", "a word here", true],
    ["\\bword\\b", "wordy", false],
    ["(ab)*c", "abababc", true],
    ["a.c", "a\nc", false],
    ["[\\d]+", "a1", true],
    ["[]a]+", "]a]", false],
    ["[^]", "\n", true],
    ["[\\]]+", "]]", true],
    ["^(?:ab|cd)+$", "abcdab", true],
    ["a|", "b", true],
    ["^$", "", true],
    ["\\+8801[3-9]\\d{8}", "+8801712345678", true],
    ["colou?r", "color", true],
    ["a+?", "aaa", true],
  ];
  for (const [pattern, input, expected] of cases) {
    assert.equal(safeRegexTest(pattern, input), expected, `${pattern} vs ${JSON.stringify(input)}`);
    assert.equal(new RegExp(pattern).test(input), expected, `native agrees: ${pattern}`);
  }
});

test("SEC-22: unsupported/dangerous constructs are refused, not run", () => {
  for (const pattern of ["(a)\\1", "(?=a)b", "(?<=a)b", "(?<name>a)", "[a-", "(a", "a{100000}", "x".repeat(501), ""]) {
    assert.throws(() => compileSafeRegex(pattern), SafeRegexError, pattern.slice(0, 30));
  }
  assert.throws(() => safeRegexTest("a+", "a".repeat(10_001)), SafeRegexError);
});

test("SEC-22/21: automation schema pattern + url fields", () => {
  const fields = {
    code: { type: "string", pattern: "(a+)+$" },
    hook: { type: "url" },
  };
  assert.deepEqual(validateFieldDefs(fields), []);
  // Catastrophic pattern against hostile input: error list, no hang.
  assert.ok(validateConfig(fields, { code: `${"a".repeat(200)}!`, hook: "https://example.com/" })
    .some((e) => e.includes("does not match")));
  assert.deepEqual(validateConfig(fields, { code: "aaa", hook: "https://example.com/" }), []);
  for (const hook of ["file:///etc/passwd", "javascript:alert(1)", "http://example.com/", "https://127.0.0.1/", "https://[fd00::1]/"]) {
    assert.ok(validateConfig(fields, { code: "aaa", hook }).length > 0, hook);
  }
  assert.ok(validateFieldDefs({ bad: { type: "string", pattern: "(a)\\1" } })
    .some((e) => e.includes("invalid pattern")));
});

test("SEC-22: ai eval matches pattern cannot hang the run", async () => {
  const report = await runEval(
    [
      { name: "redos", input: "x", expect: { matches: "(a+)+$" } },
      { name: "bad-pattern", input: "x", expect: { matches: "(a)\\1" } },
      { name: "ok", input: "x", expect: { matches: "^a+$" } },
    ],
    async () => "a".repeat(200),
  );
  assert.equal(report.results[0].passed, true);
  assert.equal(report.results[1].passed, false);
  assert.match(report.results[1].error, /invalid matches pattern/);
  assert.equal(report.results[2].passed, true);
});

test("SEC-22: template + redact recursion depth caps", () => {
  let deep = "{{trigger.x}}";
  for (let i = 0; i < 200; i++) deep = [deep];
  assert.throws(() => resolveTemplates(deep, { trigger: { x: 1 } }), /nested deeper/);
  const errors = [];
  validateTemplates(deep, "config", null, errors);
  assert.ok(errors.some((e) => e.includes("nested deeper")));

  let payload = { email: "a@example.com" };
  for (let i = 0; i < 200; i++) payload = { nested: payload };
  const { value, redactions } = redact(payload);
  assert.ok(redactions.some((r) => r.reason === "too_deep"));
  assert.ok(!JSON.stringify(value).includes("a@example.com"));
});
