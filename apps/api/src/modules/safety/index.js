/**
 * Safety module entry (coordinator merge, steps 281-285): the
 * child-safety submodule behind one discovered module name, so
 * registry discovery/readiness sees a real entry instead of
 * no-entry and the wired routes register under "safety".
 * Namespaced re-export only, matching the academic entry shape.
 */
export * as childSafety from "./child-safety/index.js";
