const MILLISECONDS_PER_SECOND = 1000;
const MILLISECONDS_PER_TENTH = 100;
const MILLISECONDS_PER_MINUTE = 60000;

/**
 * A check duration: "999 ms", "59.9 s", "1 min 5 s". Every unit is cut, not
 * rounded, so 59999 ms never reads as a full minute. Integer arithmetic keeps
 * floating point out of the tenths.
 */
export function formatDuration(milliseconds: number): string {
  if (milliseconds < MILLISECONDS_PER_SECOND) {
    return `${milliseconds} ms`;
  }
  if (milliseconds < MILLISECONDS_PER_MINUTE) {
    const seconds = Math.floor(milliseconds / MILLISECONDS_PER_SECOND);
    const tenths = Math.floor((milliseconds % MILLISECONDS_PER_SECOND) / MILLISECONDS_PER_TENTH);
    return `${seconds}.${tenths} s`;
  }
  const minutes = Math.floor(milliseconds / MILLISECONDS_PER_MINUTE);
  const seconds = Math.floor((milliseconds % MILLISECONDS_PER_MINUTE) / MILLISECONDS_PER_SECOND);
  return `${minutes} min ${seconds} s`;
}

/** An ISO 8601 UTC time as "2026-12-22 01:02:03 UTC". */
export function formatUtcTime(isoTime: string): string {
  const time = new Date(isoTime).toISOString();
  return `${time.slice(0, 10)} ${time.slice(11, 19)} UTC`;
}
