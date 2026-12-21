/**
 * Communication module entry (coordinator merge, steps 256-260):
 * the notice submodule behind one discovered module name, so
 * registry discovery sees a real entry and wired routes register
 * under "communication". Namespaced re-export only, matching the
 * academic entry shape. No social feed lives here.
 */
export * as notice from "./notice/index.js";
