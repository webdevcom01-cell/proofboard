import type { JSX } from "react";
import type {
  AllowedView,
  DetailView,
  FindingView,
  RawJson,
  TestdiffView,
} from "@/domain/testdiff-view";

// Every value from the report is plain React text, exactly as sent, inside the
// `testdiff-report` block, which keeps its spaces and line breaks.

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** R5: "not submitted" is never 0 findings. */
function testdiffSentence(testdiff: TestdiffView): string {
  switch (testdiff.kind) {
    case "not-submitted":
      return "No testdiff report was submitted with this run.";
    case "unreadable":
      return "The stored testdiff report cannot be read.";
    case "reported":
      return `testdiff reported ${plural(testdiff.findings.length, "finding", "findings")} and ${plural(testdiff.allowed.length, "allowed entry", "allowed entries")}.`;
  }
}

function Raw({ raw }: { readonly raw: RawJson }): JSX.Element {
  return raw.ok ? <pre>{raw.value}</pre> : <p>{raw.error}</p>;
}

function Details({ details }: { readonly details: readonly DetailView[] }): JSX.Element | null {
  if (details.length === 0) {
    return null;
  }
  return (
    <dl className="testdiff-details">
      {details.map((detail) => (
        <DetailRow key={detail.label} label={detail.label} value={detail.value} />
      ))}
    </dl>
  );
}

function DetailRow({ label, value }: DetailView): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

/** The kind, location and details or raw JSON of one finding, below its `h4`. */
function FindingBody({ finding }: { readonly finding: FindingView }): JSX.Element {
  return (
    <>
      {finding.location !== undefined && (
        <p>
          <code>{finding.location}</code>
        </p>
      )}
      {finding.form === "known" ? <Details details={finding.details} /> : <Raw raw={finding.raw} />}
    </>
  );
}

function FindingItem({ finding }: { readonly finding: FindingView }): JSX.Element {
  return (
    <li>
      <h4 className="failed">{finding.kind ?? "Finding of no known kind"}</h4>
      <FindingBody finding={finding} />
    </li>
  );
}

function AllowedItem({ entry }: { readonly entry: AllowedView }): JSX.Element {
  if (entry.form === "raw") {
    return (
      <li>
        <h4>Allowed entry of no known shape</h4>
        <Raw raw={entry.raw} />
      </li>
    );
  }
  return (
    <li>
      <h4>{entry.finding.kind ?? "Finding of no known kind"}</h4>
      <FindingBody finding={entry.finding} />
      <Details
        details={[
          { label: "Reason", value: entry.reason },
          { label: "Source", value: entry.source },
        ]}
      />
    </li>
  );
}

/** Every finding and every allowed entry, in report order (R12). */
function ReportedEntries({
  findings,
  allowed,
}: {
  readonly findings: readonly FindingView[];
  readonly allowed: readonly AllowedView[];
}): JSX.Element {
  // Entries carry no id and may repeat; the position is stable for an immutable run (R1).
  return (
    <div className="testdiff-report">
      {findings.length > 0 && (
        <>
          <h3>Findings</h3>
          <ol className="testdiff-entries">
            {findings.map((finding, position) => (
              <FindingItem key={position} finding={finding} />
            ))}
          </ol>
        </>
      )}
      {allowed.length > 0 && (
        <>
          <h3>Allowed</h3>
          <ol className="testdiff-entries">
            {allowed.map((entry, position) => (
              <AllowedItem key={position} entry={entry} />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

export function TestdiffReport({ testdiff }: { readonly testdiff: TestdiffView }): JSX.Element {
  return (
    <>
      <p>{testdiffSentence(testdiff)}</p>
      {testdiff.kind === "unreadable" && <pre>{testdiff.stored}</pre>}
      {testdiff.kind === "reported" && (
        <ReportedEntries findings={testdiff.findings} allowed={testdiff.allowed} />
      )}
    </>
  );
}
