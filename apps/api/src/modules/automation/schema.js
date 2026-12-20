// Declarative config-schema validation. Config is data only: a schema can
// never declare a code/script/function field, so no definition can smuggle
// executable content into a workflow.
// SEC-21/22: `url` fields are https + public-host only, and user
// `pattern`s run on the linear-time NFA in shared/safe-regex.js —
// never `new RegExp`, so a catastrophic pattern cannot pin the process.
import { compileSafeRegex } from "../../shared/safe-regex.js";
import { isSafeHttpsUrl } from "../../shared/url-safety.js";
export const FIELD_TYPES = Object.freeze(["string","number","integer","boolean","enum","array","object","url","secret_ref","any"]);
const FORBIDDEN_KEYS = new Set(["__proto__","constructor","prototype","script","code","eval","function","shell","command","handler","module","require","import"]);
export const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
export const hasTemplate = (v) => typeof v === "string" && v.includes("{{");

/** Deep scan: forbidden keys anywhere, size/depth caps. Returns errors[]. */
export function scanData(value, path = "$", depth = 0, errors = []) {
  if (depth > 8) { errors.push(`${path}: nesting too deep (max 8)`); return errors; }
  if (typeof value === "string" && value.length > 10000) errors.push(`${path}: string too long (max 10000)`);
  if (Array.isArray(value)) {
    if (value.length > 200) errors.push(`${path}: array too long (max 200)`);
    value.forEach((v, i) => scanData(v, `${path}[${i}]`, depth + 1, errors));
  } else if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 100) errors.push(`${path}: too many keys (max 100)`);
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) errors.push(`${path}.${k}: forbidden key (arbitrary code is not allowed)`);
      scanData(value[k], `${path}.${k}`, depth + 1, errors);
    }
  } else if (value !== null && !["string","number","boolean","undefined"].includes(typeof value)) {
    errors.push(`${path}: only JSON data is allowed, got ${typeof value}`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) errors.push(`${path}: number must be finite`);
  return errors;
}

export function validateFieldDefs(fields, path = "fields") {
  const errors = [];
  if (!isPlainObject(fields)) return [`${path} must be an object`];
  for (const [name, f] of Object.entries(fields)) {
    if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(name)) errors.push(`${path}.${name}: invalid field name`);
    if (!isPlainObject(f) || !FIELD_TYPES.includes(f.type)) { errors.push(`${path}.${name}: type must be one of ${FIELD_TYPES.join("|")}`); continue; }
    if (f.type === "enum" && (!Array.isArray(f.values) || !f.values.length)) errors.push(`${path}.${name}: enum needs non-empty values`);
    if (f.pattern !== undefined) {
      try { compileSafeRegex(f.pattern); }
      catch (err) { errors.push(`${path}.${name}: invalid pattern (${err.message})`); }
    }
  }
  return errors;
}

/** Validate a config object against field defs. Strict: unknown keys fail. */
export function validateConfig(fields, config, path = "config") {
  const errors = [];
  if (!isPlainObject(config)) return [`${path} must be an object`];
  for (const k of Object.keys(config)) if (!(k in fields)) errors.push(`${path}.${k}: unknown field`);
  for (const [name, f] of Object.entries(fields)) {
    const v = config[name], p = `${path}.${name}`;
    if (v === undefined) { if (f.required) errors.push(`${p} is required`); continue; }
    if (hasTemplate(v) && ["string","url","secret_ref","enum"].includes(f.type)) continue; // resolved at run time, re-checked then
    switch (f.type) {
      case "any": break;
      case "string": case "url": case "secret_ref": {
        if (typeof v !== "string" || !v.length) { errors.push(`${p} must be a non-empty string`); break; }
        if (f.maxLength && v.length > f.maxLength) errors.push(`${p} exceeds maxLength ${f.maxLength}`);
        if (f.pattern !== undefined) {
          let matched = false;
          try { matched = compileSafeRegex(f.pattern).test(v); }
          catch (err) { errors.push(`${p}: invalid pattern (${err.message})`); matched = true; }
          if (!matched) errors.push(`${p} does not match required pattern`);
        }
        if (f.type === "secret_ref" && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,127}$/.test(v))
          errors.push(`${p} must be a secret reference id, never a secret value`);
        if (f.type === "url" && !isSafeHttpsUrl(v))
          errors.push(`${p} must be a public https URL (no credentials, no private/internal host)`);
        break;
      }
      case "number": case "integer": {
        if (typeof v !== "number" || !Number.isFinite(v)) { errors.push(`${p} must be a number`); break; }
        if (f.type === "integer" && !Number.isInteger(v)) errors.push(`${p} must be an integer`);
        if (f.min !== undefined && v < f.min) errors.push(`${p} must be >= ${f.min}`);
        if (f.max !== undefined && v > f.max) errors.push(`${p} must be <= ${f.max}`);
        break;
      }
      case "boolean": if (typeof v !== "boolean") errors.push(`${p} must be a boolean`); break;
      case "enum": if (!f.values.includes(v)) errors.push(`${p} must be one of ${f.values.join("|")}`); break;
      case "array": if (!Array.isArray(v)) errors.push(`${p} must be an array`); break;
      case "object": if (!isPlainObject(v)) errors.push(`${p} must be an object`); break;
    }
  }
  return errors;
}
