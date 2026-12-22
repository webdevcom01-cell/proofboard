import type { JSX } from "react";
import { getDatabase } from "@/db/connection";
import { listRepos, listRuns, type RunListItem } from "@/db/run-list";
import { isOverride } from "@/domain/note-rule";
import {
  parseRunFilter,
  type RawSearchParams,
  type RunFilter,
  STATUS_FILTERS,
  type StatusFilter,
} from "@/domain/run-filter";
import type { TestdiffSummary } from "@/domain/testdiff-report";

export const dynamic = "force-dynamic";

const STATUS_LABELS: Record<StatusFilter, string> = {
  pending: "Pending",
  approved: "Approved",
  "needs-fix": "Needs fix",
  all: "All",
};

const SHORT_SHA_LENGTH = 7;

function FilterForm({
  filter,
  repos,
}: {
  readonly filter: RunFilter;
  readonly repos: readonly string[];
}): JSX.Element {
  // A repo from the URL that has no run is still offered and selected.
  // Otherwise the form would say "All repos" above an empty list.
  const repoOptions =
    filter.repo === undefined || repos.includes(filter.repo) ? repos : [...repos, filter.repo];
  return (
    // Without autoComplete="off" the browser restores the old select values on
    // Back, so the form could name one repo above a list of all repos.
    <form method="get" action="/" className="filters" autoComplete="off">
      <label htmlFor="repo">Repo</label>
      <select id="repo" name="repo" defaultValue={filter.repo ?? ""}>
        <option value="">All repos</option>
        {repoOptions.map((repo) => (
          <option key={repo} value={repo}>
            {repo}
          </option>
        ))}
      </select>
      <label htmlFor="status">Status</label>
      <select id="status" name="status" defaultValue={filter.status}>
        {STATUS_FILTERS.map((status) => (
          <option key={status} value={status}>
            {STATUS_LABELS[status]}
          </option>
        ))}
      </select>
      <button type="submit">Apply</button>
    </form>
  );
}

const NOT_SUBMITTED_TITLE = "No testdiff report was submitted with this run";
const UNREADABLE_TITLE = "The stored testdiff report cannot be read";

/** R5: a missing report is "—", never 0. Only findings use the failed style. */
function TestdiffCells({ testdiff }: { readonly testdiff: TestdiffSummary }): JSX.Element {
  if (testdiff.kind !== "reported") {
    const [text, title] =
      testdiff.kind === "not-submitted" ? ["—", NOT_SUBMITTED_TITLE] : ["?", UNREADABLE_TITLE];
    return (
      <>
        <td className="count" title={title}>
          {text}
        </td>
        <td className="count" title={title}>
          {text}
        </td>
      </>
    );
  }
  return (
    <>
      <td className={testdiff.findings > 0 ? "count failed" : "count"}>{testdiff.findings}</td>
      <td className="count">{testdiff.allowed}</td>
    </>
  );
}

function RunRow({ run }: { readonly run: RunListItem }): JSX.Element {
  return (
    <tr>
      <td>{run.repo}</td>
      <td>{run.branch}</td>
      <td>
        <code>{run.commitSha.slice(0, SHORT_SHA_LENGTH)}</code>
      </td>
      <td>
        {/* A plain link: next/link would prefetch every listed run page. */}
        <a href={`/runs/${run.id}`}>{run.title}</a>
      </td>
      <td className={run.failedChecks > 0 ? "count failed" : "count"}>{run.failedChecks}</td>
      <TestdiffCells testdiff={run.testdiff} />
      <td className="count">{run.screenshots}</td>
      <td>
        {run.status}
        {/* R11: an approval that needed a note; the row carries the same evidence. */}
        {isOverride(run.status, run) && (
          <>
            {" "}
            <span className="override">override</span>
          </>
        )}
        {/* R3: a label next to the status, not a fourth status. */}
        {run.superseded && (
          <>
            {" "}
            <span className="superseded">superseded</span>
          </>
        )}
      </td>
    </tr>
  );
}

function RunTable({ runs }: { readonly runs: readonly RunListItem[] }): JSX.Element {
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Repo</th>
          <th scope="col">Branch</th>
          <th scope="col">SHA</th>
          <th scope="col">Title</th>
          <th scope="col" className="count">
            Failed checks
          </th>
          <th scope="col" className="count">
            Findings
          </th>
          <th scope="col" className="count">
            Allowed
          </th>
          <th scope="col" className="count">
            Screenshots
          </th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <RunRow key={run.id} run={run} />
        ))}
      </tbody>
    </table>
  );
}

// Typed by hand and not with the generated `PageProps`: CI runs the typecheck
// before the build, when `.next/types` does not exist yet.
export default async function RunListPage({
  searchParams,
}: {
  readonly searchParams: Promise<RawSearchParams>;
}): Promise<JSX.Element> {
  const filter = parseRunFilter(await searchParams);
  const database = getDatabase();
  const runs = listRuns(database, filter);
  return (
    <main>
      <h1>Proof Board</h1>
      <FilterForm filter={filter} repos={listRepos(database)} />
      {runs.length === 0 ? <p>No runs match these filters.</p> : <RunTable runs={runs} />}
    </main>
  );
}
