/**
 * Migrations module entry (coordinator merge, steps 181-190).
 * Namespaced re-exports only: the migration gate and its rollback
 * submodule share export names (fail, errorMessages, ERROR_HTTP,
 * normaliseMigration) and a flat merge would silently shadow them.
 */
export * as gate from "./service.js";
export * as policy from "./policy.js";
export * as errors from "./errors.js";
export * as routes from "./routes.js";
export * as screen from "./screen.js";
export * as rollback from "./rollback/index.js";
export { createMigrationService } from "./service.js";
export { createMigrationRoutes, MIGRATION_ROUTES } from "./routes.js";
