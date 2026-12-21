/**
 * Design module entry (coordinator merge, steps 166-170): the
 * accessibility submodule behind one discovered module name, so
 * registry discovery/readiness sees a real entry instead of
 * no-entry and the wired route registers under "design".
 * Namespaced re-export only, matching the platform entry shape.
 */
export * as accessibility from "./accessibility/index.js";
