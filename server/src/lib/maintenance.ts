/**
 * Long-running maintenance statements (CREATE INDEX CONCURRENTLY) need a connection with no time
 * limit and outside any transaction. postgres.ts registers one; with PGlite (tests, local) there is
 * none and callers fall back to plain statements.
 */
type Runner = (sql: string) => Promise<void>;
let runner: Runner | null = null;

export function setMaintenanceRunner(r: Runner) {
  runner = r;
}

export function maintenanceRunner(): Runner | null {
  return runner;
}
