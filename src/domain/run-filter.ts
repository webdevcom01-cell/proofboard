export const RUN_STATUSES = ["pending", "approved", "needs-fix"] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export const STATUS_FILTERS = [...RUN_STATUSES, "all"] as const;

export type StatusFilter = (typeof STATUS_FILTERS)[number];

export type RunFilter = {
  readonly status: StatusFilter;
  /** Exact match. `undefined` means all repos. */
  readonly repo: string | undefined;
};

/** URL search parameters as Next.js hands them over: a repeated key is an array. */
export type RawSearchParams = Readonly<Record<string, string | readonly string[] | undefined>>;

const DEFAULT_STATUS: StatusFilter = "pending";

/**
 * Turns the search parameters of the run list into a filter. Anything that is
 * not one clear value falls back to the default, so a hand-edited URL never
 * fails: `status` to `pending`, `repo` to all repos.
 */
export function parseRunFilter(searchParams: RawSearchParams): RunFilter {
  const { status, repo } = searchParams;
  return {
    status: STATUS_FILTERS.find((candidate) => candidate === status) ?? DEFAULT_STATUS,
    repo: typeof repo === "string" && repo !== "" ? repo : undefined,
  };
}
