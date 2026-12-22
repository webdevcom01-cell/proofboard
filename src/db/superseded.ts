/**
 * R3, the one SQL definition of superseded, for a query that reads `runs AS run`.
 * A run is superseded when it is pending and another run of the same repo and
 * branch, whatever its status, is newer. "Newer" compares (created_at, rowid):
 * rowid breaks the tie between runs that arrive in the same millisecond. The
 * subquery reads all runs, so a filter or a limit of the outer query cannot
 * hide the newer run. SQLite yields 0 or 1.
 */
export const SUPERSEDED_SQL = `run.status = 'pending' AND EXISTS (
    SELECT 1 FROM runs AS newer
    WHERE newer.repo = run.repo
      AND newer.branch = run.branch
      AND (newer.created_at, newer.rowid) > (run.created_at, run.rowid)
  )`;
