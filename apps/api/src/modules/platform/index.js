/**
 * Platform module entry (coordinator merges, steps 141-165 and
 * 171-190): the platform submodules behind one discovered module
 * name, so registry discovery/readiness sees a real entry instead
 * of no-entry and the wired routes register under "platform".
 * Namespaced re-exports only: the submodules share export names
 * (fail, errorMessages, CATEGORIES) and a flat merge would
 * silently shadow them.
 */
export * as rateLimit from "./rate-limit/index.js";
export * as restoreDrill from "./restore-drill/index.js";
export * as errors from "./errors/index.js";
export * as apiContract from "./api-contract/index.js";
export * as dataModel from "./data-model/index.js";
export * as migrations from "./migrations/index.js";
export * as killSwitch from "./kill-switch/index.js";
export * as secrets from "./secrets/index.js";
