import { notFound } from "next/navigation";
import type { JSX } from "react";
import { getDatabase } from "@/db/connection";
import {
  type CheckDetail,
  findRunDetail,
  type RunDetail,
  type ScreenshotDetail,
} from "@/db/run-detail";
import { formatDuration, formatUtcTime } from "@/domain/format";
import { isOverride } from "@/domain/note-rule";
import { DecisionForm } from "./decision-form.client";
import { TestdiffReport } from "./testdiff-report";

export const dynamic = "force-dynamic";

// Every submitted value is rendered as plain React text, exactly as sent: the
// verifier is trusted for its evidence, not for markup (INTENT.md, known risks).

function RunFacts({ run }: { readonly run: RunDetail }): JSX.Element {
  return (
    <dl className="run-facts">
      <dt>Repo</dt>
      <dd>{run.repo}</dd>
      <dt>Branch</dt>
      <dd>{run.branch}</dd>
      <dt>Commit</dt>
      <dd>
        <code>{run.commitSha}</code>
      </dd>
      {run.prUrl !== undefined && (
        <>
          <dt>Pull request</dt>
          <dd>
            <a href={run.prUrl} rel="noreferrer">
              {run.prUrl}
            </a>
          </dd>
        </>
      )}
      <dt>Submitted</dt>
      <dd>
        <time dateTime={run.createdAt}>{formatUtcTime(run.createdAt)}</time>
      </dd>
      <dt>Status</dt>
      <dd>
        {run.status}
        {/* R11: an approval that needed a note. */}
        {isOverride(run.status, run.evidence) && (
          <>
            {" "}
            <span className="override">override</span>
          </>
        )}
        {/* R3: a label next to the status, as in the list, not a fourth status. */}
        {run.superseded && (
          <>
            {" "}
            <span className="superseded">superseded</span>
          </>
        )}
      </dd>
    </dl>
  );
}

/** An empty output is submitted evidence; an absent one shows nothing. */
function CheckOutput({ check }: { readonly check: CheckDetail }): JSX.Element | null {
  if (check.outputTail === undefined) {
    return null;
  }
  if (check.outputTail === "") {
    return <p>The output is empty.</p>;
  }
  return (
    <details open={check.status === "failed"}>
      <summary>Output</summary>
      <pre>{check.outputTail}</pre>
    </details>
  );
}

function CheckItem({ check }: { readonly check: CheckDetail }): JSX.Element {
  return (
    <li className="check">
      <h3>{check.name}</h3>
      <p>
        <span className={check.status === "failed" ? "failed" : undefined}>{check.status}</span>
        {check.durationMs !== undefined && ` in ${formatDuration(check.durationMs)}`}
      </p>
      <pre>{check.command}</pre>
      <CheckOutput check={check} />
    </li>
  );
}

function ScreenshotItem({ screenshot }: { readonly screenshot: ScreenshotDetail }): JSX.Element {
  const source = `/api/artifacts/${screenshot.id}`;
  return (
    <li>
      <figure>
        <a href={source}>
          <img src={source} alt={screenshot.originalName} loading="lazy" />
        </a>
        <figcaption>{screenshot.originalName}</figcaption>
      </figure>
    </li>
  );
}

function Screenshots({
  screenshots,
}: {
  readonly screenshots: readonly ScreenshotDetail[];
}): JSX.Element {
  if (screenshots.length === 0) {
    return <p>No screenshots were submitted with this run.</p>;
  }
  return (
    <ul className="screenshots">
      {screenshots.map((screenshot) => (
        <ScreenshotItem key={screenshot.id} screenshot={screenshot} />
      ))}
    </ul>
  );
}

/** The current decision (R10), then the form that replaces it. */
function Decision({ run }: { readonly run: RunDetail }): JSX.Element {
  return (
    <>
      {run.decidedAt === undefined ? (
        <p>No decision yet.</p>
      ) : (
        <dl className="run-facts">
          <dt>Decided</dt>
          <dd>
            <time dateTime={run.decidedAt}>{formatUtcTime(run.decidedAt)}</time>
          </dd>
          <dt>Note</dt>
          <dd>{run.decisionNote === undefined ? "No note." : <pre>{run.decisionNote}</pre>}</dd>
        </dl>
      )}
      <DecisionForm runId={run.id} evidence={run.evidence} note={run.decisionNote ?? ""} />
    </>
  );
}

// Typed by hand and not with the generated `PageProps`: CI runs the typecheck
// before the build, when `.next/types` does not exist yet.
export default async function RunPage({
  params,
}: {
  readonly params: Promise<{ readonly id: string }>;
}): Promise<JSX.Element> {
  const { id } = await params;
  const run = findRunDetail(getDatabase(), id);
  if (run === undefined) {
    notFound();
  }
  return (
    <main className="run-page">
      {/* A plain link: next/link would prefetch while the page is shown. */}
      <a href="/">All runs</a>
      <h1>{run.title}</h1>
      <RunFacts run={run} />
      <h2>Checks</h2>
      <ol className="checks">
        {run.checks.map((check, position) => (
          // Check names may repeat; the position is stable for an immutable run (R1).
          <CheckItem key={position} check={check} />
        ))}
      </ol>
      <h2>testdiff</h2>
      <TestdiffReport testdiff={run.testdiff} />
      <h2>Screenshots</h2>
      <Screenshots screenshots={run.screenshots} />
      <h2>Decision</h2>
      <Decision run={run} />
    </main>
  );
}
