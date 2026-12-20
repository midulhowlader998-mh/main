import { fail } from "./errors.js";
import { validateFieldDefs, isPlainObject } from "./schema.js";

// Trigger/action definitions are the marketplace catalogue. A definition is
// declarative metadata + a config schema. Executable behaviour comes ONLY
// from host-injected handler functions keyed by action id (engine.js) or the
// built-in pure actions. A definition can never carry code: registering one
// with a string handler / script field is rejected outright.
export const SCOPES = Object.freeze([
  "network.http","notify.send","records.read","records.write","webhook.send","ai.generate","mail.send",
]);
export const FORBIDDEN_ACTIONS = Object.freeze([
  "code","script","eval","function","shell","exec","sql","raw_http","browser","file_read","file_write",
]);
const ID = /^[a-z][a-z0-9_]{1,63}$/;

export const BUILTIN_TRIGGERS = Object.freeze({
  manual: { kind: "trigger", id: "manual", costUnits: 0, fields: {} },
  schedule: { kind: "trigger", id: "schedule", costUnits: 0, fields: {
    cron: { type: "string", required: true, maxLength: 100 },
    timezone: { type: "string", maxLength: 64 },
  } },
  webhook: { kind: "trigger", id: "webhook", costUnits: 0, fields: {
    // Reference only. The secret itself lives in the host secret store and
    // is resolved at verification time; it is never stored on a workflow.
    secretRef: { type: "secret_ref", required: true },
  } },
  event: { kind: "trigger", id: "event", costUnits: 0, fields: {
    event: { type: "string", required: true, maxLength: 128, pattern: "^[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+$" },
    filter: { type: "object" }, // declarative equality match on payload fields
  } },
});

export const BUILTIN_ACTIONS = Object.freeze({
  condition: { kind: "action", id: "condition", costUnits: 0, pure: true, fields: {
    condition: { type: "object", required: true },
  } },
  transform: { kind: "action", id: "transform", costUnits: 1, pure: true, fields: {
    mapping: { type: "object", required: true }, // target field -> template/value
  } },
  set_variable: { kind: "action", id: "set_variable", costUnits: 1, pure: true, fields: {
    name: { type: "string", required: true, pattern: "^[a-z][a-zA-Z0-9_]{0,63}$" },
    value: { type: "any", required: true },
  } },
  log: { kind: "action", id: "log", costUnits: 1, pure: true, fields: {
    message: { type: "string", required: true, maxLength: 500 },
  } },
  delay: { kind: "action", id: "delay", costUnits: 0, pure: true, fields: {
    seconds: { type: "integer", required: true, min: 0, max: 604800 }, // max 7 days
  } },
  http_request: { kind: "action", id: "http_request", costUnits: 5, handlerRequired: true, scopes: ["network.http"], fields: {
    url: { type: "url", required: true, maxLength: 2048 },
    method: { type: "enum", required: true, values: ["GET","POST","PUT","PATCH","DELETE"] },
    headers: { type: "object" }, body: { type: "any" },
    timeoutMs: { type: "integer", min: 100, max: 10000 },
    secretRef: { type: "secret_ref" }, // host injects auth from secret store
  } },
  send_webhook: { kind: "action", id: "send_webhook", costUnits: 3, handlerRequired: true, scopes: ["webhook.send"], fields: {
    url: { type: "url", required: true, maxLength: 2048 },
    secretRef: { type: "secret_ref", required: true },
    payload: { type: "object", required: true },
  } },
  send_notification: { kind: "action", id: "send_notification", costUnits: 2, handlerRequired: true, scopes: ["notify.send"], fields: {
    channel: { type: "enum", required: true, values: ["in_app","email","sms","push"] },
    recipient: { type: "string", required: true, maxLength: 320 },
    templateId: { type: "string", required: true, maxLength: 128 },
    vars: { type: "object" },
  } },
  send_email: { kind: "action", id: "send_email", costUnits: 2, handlerRequired: true, scopes: ["mail.send"], fields: {
    to: { type: "string", required: true, maxLength: 320 },
    subject: { type: "string", required: true, maxLength: 300 },
    body: { type: "string", required: true, maxLength: 10000 },
  } },
  create_record: { kind: "action", id: "create_record", costUnits: 2, handlerRequired: true, scopes: ["records.write"], fields: {
    collection: { type: "string", required: true, pattern: "^[a-z][a-z0-9_]{1,63}$" },
    fields: { type: "object", required: true },
  } },
  update_record: { kind: "action", id: "update_record", costUnits: 2, handlerRequired: true, scopes: ["records.write"], fields: {
    collection: { type: "string", required: true, pattern: "^[a-z][a-z0-9_]{1,63}$" },
    recordId: { type: "string", required: true, maxLength: 128 },
    fields: { type: "object", required: true },
  } },
  ai_generate: { kind: "action", id: "ai_generate", costUnits: 10, handlerRequired: true, scopes: ["ai.generate"], fields: {
    prompt: { type: "string", required: true, maxLength: 8000 },
    maxTokens: { type: "integer", min: 1, max: 4000 },
  } },
});

export class DefinitionRegistry {
  constructor({ includeBuiltins = true } = {}) {
    this.triggers = new Map(); this.actions = new Map();
    if (includeBuiltins) {
      for (const d of Object.values(BUILTIN_TRIGGERS)) this.triggers.set(d.id, structuredClone(d));
      for (const d of Object.values(BUILTIN_ACTIONS)) this.actions.set(d.id, structuredClone(d));
    }
  }
  /** Host/platform registers a marketplace action definition (metadata only). */
  register(def) {
    if (!isPlainObject(def)) fail("DEFINITION_INVALID", "definition must be an object");
    for (const k of ["handler","script","code","eval","function","module"])
      if (k in def) fail("DEFINITION_INVALID", `definition must not carry ${k}: behaviour is host-injected, never shipped as code`);
    if (!["trigger","action"].includes(def.kind)) fail("DEFINITION_INVALID", "kind must be trigger|action");
    if (typeof def.id !== "string" || !ID.test(def.id)) fail("DEFINITION_INVALID", "id must be snake_case, 2-64 chars");
    if (FORBIDDEN_ACTIONS.includes(def.id)) fail("DEFINITION_INVALID", `action ${def.id} is forbidden: no arbitrary code execution`);
    if (!Number.isInteger(def.costUnits) || def.costUnits < 0 || def.costUnits > 1000)
      fail("DEFINITION_INVALID", "costUnits must be an integer 0-1000");
    const scopes = def.scopes ?? [];
    if (!Array.isArray(scopes) || scopes.some((s) => !SCOPES.includes(s)))
      fail("DEFINITION_INVALID", `scopes must be a subset of ${SCOPES.join("|")}`);
    const fieldErrors = validateFieldDefs(def.fields ?? {});
    if (fieldErrors.length) fail("DEFINITION_INVALID", fieldErrors.join("; "), { errors: fieldErrors });
    const map = def.kind === "trigger" ? this.triggers : this.actions;
    if (map.has(def.id)) fail("DEFINITION_EXISTS", `${def.kind} ${def.id} already registered`);
    const clean = { kind: def.kind, id: def.id, costUnits: def.costUnits, scopes: [...scopes],
      handlerRequired: def.kind === "action" ? def.handlerRequired !== false : false,
      pure: !!def.pure, fields: structuredClone(def.fields ?? {}),
      name: typeof def.name === "string" ? def.name.slice(0, 120) : def.id };
    map.set(def.id, clean);
    return structuredClone(clean);
  }
  trigger(id) { return this.triggers.get(id) ?? null; }
  action(id) { return this.actions.get(id) ?? null; }
  catalogue() {
    return { triggers: [...this.triggers.values()].map((d) => structuredClone(d)),
             actions: [...this.actions.values()].map((d) => structuredClone(d)) };
  }
}
