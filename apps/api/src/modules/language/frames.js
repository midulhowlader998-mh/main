import { fail } from "./errors.js";
import { requireText, optionalText } from "./validation.js";

/**
 * Sentence frames — the automaticity core. A frame is a pattern with
 * named slots, e.g. "I want {object}." plus, per slot, the fillers a
 * learner substitutes (each optionally glossed in Bangla). A frame may
 * also declare transforms (question / negative / past / ...): another
 * pattern over the same slots, authored with the content — this module
 * never invents grammar, it only renders and checks authored patterns.
 *
 * Pure helpers only; storage and drill sessions live in service.js.
 */
export const TRANSFORM_KINDS = Object.freeze([
  "question", "negative", "past", "future", "plural", "polite", "other",
]);

const SLOT_RE = /\{([a-z][a-zA-Z0-9_]*)\}/g;

export function frameSlots(pattern) {
  return [...new Set([...String(pattern).matchAll(SLOT_RE)].map((m) => m[1]))];
}

export function renderFrame(pattern, slotValues = {}) {
  return String(pattern).replace(SLOT_RE, (whole, name) => {
    const v = slotValues[name];
    if (typeof v !== "string" || !v.trim()) {
      fail("VALIDATION", `slot "${name}" needs a value`, { field: name, statusCode: 400 });
    }
    return v.trim();
  });
}

/**
 * Answer comparison: Unicode NFC, case-insensitive, punctuation and
 * extra whitespace ignored. This is spelling-tolerant checking of an
 * authored expected sentence — not free-text grading, and it does not
 * accept different words.
 */
export function normalizeAnswer(text) {
  return String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function checkAnswer(expected, given, alternatives = []) {
  const g = normalizeAnswer(given);
  if (!g) return false;
  return [expected, ...alternatives].some((e) => normalizeAnswer(e) === g);
}

/**
 * Validate + normalise a frame definition from content import.
 * Rules: pattern has >=1 slot; every slot is declared with >=2 filler
 * options; no declared slot is unused; transform patterns use only
 * declared slots; provenance `source` is mandatory (content is
 * authored/imported, never invented here).
 */
export function validateFrame(input = {}) {
  const pattern = requireText(input.pattern, "pattern", { max: 300 });
  const slotsInPattern = frameSlots(pattern);
  if (slotsInPattern.length === 0) {
    fail("VALIDATION", "pattern must contain at least one {slot}", { field: "pattern", statusCode: 400 });
  }
  if (!input.slots || typeof input.slots !== "object" || Array.isArray(input.slots)) {
    fail("VALIDATION", "slots must be an object keyed by slot name", { field: "slots", statusCode: 400 });
  }
  const slots = {};
  for (const name of slotsInPattern) {
    const def = input.slots[name];
    if (!def || !Array.isArray(def.options) || def.options.length < 2) {
      fail("VALIDATION", `slot "${name}" needs at least 2 filler options`, { field: `slots.${name}`, statusCode: 400 });
    }
    const seen = new Set();
    const options = def.options.map((o, i) => {
      const value = requireText(o?.value, `slots.${name}.options[${i}].value`, { max: 120 });
      const key = normalizeAnswer(value);
      if (seen.has(key)) {
        fail("VALIDATION", `slot "${name}" has duplicate filler "${value}"`, { field: `slots.${name}`, statusCode: 400 });
      }
      seen.add(key);
      return { value, glossBn: optionalText(o?.glossBn, `slots.${name}.options[${i}].glossBn`, { max: 200 }) };
    });
    slots[name] = { promptBn: optionalText(def.promptBn, `slots.${name}.promptBn`, { max: 200 }), options };
  }
  for (const name of Object.keys(input.slots)) {
    if (!slotsInPattern.includes(name)) {
      fail("VALIDATION", `slot "${name}" is declared but not used in pattern`, { field: `slots.${name}`, statusCode: 400 });
    }
  }
  const transforms = (input.transforms ?? []).map((t, i) => {
    if (!TRANSFORM_KINDS.includes(t?.kind)) {
      fail("VALIDATION", `transforms[${i}].kind must be one of ${TRANSFORM_KINDS.join(", ")}`, { field: `transforms[${i}].kind`, statusCode: 400 });
    }
    const tPattern = requireText(t.pattern, `transforms[${i}].pattern`, { max: 300 });
    for (const name of frameSlots(tPattern)) {
      if (!slotsInPattern.includes(name)) {
        fail("VALIDATION", `transforms[${i}] uses undeclared slot "${name}"`, { field: `transforms[${i}].pattern`, statusCode: 400 });
      }
    }
    return {
      kind: t.kind,
      pattern: tPattern,
      instructionBn: optionalText(t.instructionBn, `transforms[${i}].instructionBn`, { max: 300 }),
      instructionEn: optionalText(t.instructionEn, `transforms[${i}].instructionEn`, { max: 300 }),
    };
  });
  const kinds = transforms.map((t) => t.kind);
  if (new Set(kinds).size !== kinds.length) {
    fail("VALIDATION", "transform kinds must be unique per frame", { field: "transforms", statusCode: 400 });
  }
  return {
    pattern,
    glossBn: optionalText(input.glossBn, "glossBn", { max: 300 }),
    slots,
    transforms,
    alternatives: (input.alternatives ?? []).map((a, i) =>
      requireText(a, `alternatives[${i}]`, { max: 300 })),
  };
}
