/**
 * Type declarations for @main/db (runtime is plain JS in this folder).
 * Kept in step with index.js exports; the root typecheck gate
 * (`npm run typecheck`) fails if a TS caller uses these wrongly.
 */

export class DbError extends Error {
  readonly code: string;
  readonly cause?: unknown;
  readonly report?: unknown;
  constructor(code: string, message: string, options?: { cause?: unknown; report?: unknown });
}

export type SslMode = "disable" | "require" | "verify-full";

export interface DbConfigInput {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  sslMode?: SslMode;
  maxPool?: number;
  statementTimeoutMs?: number;
  applicationName?: string;
}

export interface DbConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string | null;
  readonly password: string | null;
  readonly sslMode: SslMode;
  readonly maxPool: number;
  readonly statementTimeoutMs: number;
  readonly applicationName: string;
}

export function isLoopbackHost(host: unknown): boolean;
export function resolveDbConfig(
  input?: DbConfigInput,
  env?: Record<string, string | undefined>,
): DbConfig;
export function toPgPoolOptions(config: DbConfig): Record<string, unknown>;
export function describeConfig(config: DbConfig): {
  host: string;
  port: number;
  database: string;
  user: string | null;
  sslMode: SslMode;
  sslVerified: boolean;
  sslWarning?: string;
  maxPool: number;
};

export type DbRow = Record<string, unknown>;

export interface QueryResult {
  rows: DbRow[];
  rowCount: number;
}

export interface DbClient {
  query(text: string, params?: unknown[]): Promise<QueryResult>;
  execSql(sql: string): Promise<void>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  withTenant<T>(tenantId: string, fn: (tx: DbClient) => Promise<T>): Promise<T>;
  release(): void;
}

export interface PostgresAdapter {
  describe(): ReturnType<typeof describeConfig> | null;
  query(text: string, params?: unknown[]): Promise<QueryResult>;
  connect(): Promise<DbClient>;
  withClient<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
  transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
  withTenant<T>(tenantId: string, fn: (tx: DbClient) => Promise<T>): Promise<T>;
  healthCheck(): Promise<
    { ok: true; latencyMs: number } | { ok: false; code: string; error: string }
  >;
  close(): Promise<void>;
}

export interface PostgresAdapterOptions extends DbConfigInput {
  pool?: unknown;
  config?: DbConfigInput;
  env?: Record<string, string | undefined>;
}

export function createPostgresAdapter(options?: PostgresAdapterOptions): PostgresAdapter;
export function quoteIdent(name: string): string;
export function validateQuery(text: string, params?: unknown[]): true;

export const TRACKING_TABLE: "schema_migrations";

export interface Migration {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly upSql: string;
  readonly downSql: string | null;
  readonly checksum: string;
  readonly transactional: boolean;
}

export function validateMigrationScope(scope: string | null | undefined): string | null;
export function checksumOf(sql: string): string;
export function parseMigrationFilename(
  filename: string,
): { version: number; name: string; down: boolean; id: string } | null;
export function defineMigration(input: {
  id: string;
  upSql: string;
  downSql?: string | null;
  transactional?: boolean;
}): Migration;
export function loadMigrations(dir: string): Promise<Migration[]>;
export function planMigrations(
  migrations: Migration[],
  applied: { id: string; checksum: string }[] | null | undefined,
  options?: { scope?: string | null },
): Record<string, unknown>;
export function stripTransactionWrapper(sql: string): { sql: string; stripped: boolean };
export function runMigrations(input: {
  adapter: PostgresAdapter;
  migrations: Migration[];
  dryRun?: boolean;
  scope?: string | null;
}): Promise<Record<string, unknown>>;
export function rollbackMigrations(input: {
  adapter: PostgresAdapter;
  migrations: Migration[];
  steps?: number;
  dryRun?: boolean;
  scope?: string | null;
}): Promise<Record<string, unknown>>;

export interface MigrationPlanScope {
  scope: string;
  dir: string;
  migrations: Migration[];
}
export function discoverMigrationPlan(
  rootDir: string,
): Promise<MigrationPlanScope[]>;
export function runPgProof(options: {
  rootDir: string;
  createAdapter: () => PostgresAdapter;
  createIdentity: (adapter: PostgresAdapter) => unknown;
  createRateLimitStore: (adapter: PostgresAdapter) => unknown;
  allowNonempty?: boolean;
  reapply?: boolean;
  live?: boolean;
  log?: (line: string) => void;
}): Promise<Record<string, unknown>>;
