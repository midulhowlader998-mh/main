/**
 * Academic module entry (coordinator merge, steps 211-215): the
 * classes submodule behind one discovered module name, so registry
 * discovery/readiness sees a real entry instead of no-entry and
 * the wired routes register under "academic". Namespaced
 * re-export only, matching the platform/design entry shape.
 */
export * as classes from "./classes/index.js";
export * as sections from "./sections/index.js";
export * as subjects from "./subjects/index.js";
export * as routine from "./routine/index.js";
export * as attendance from "./attendance/index.js";
