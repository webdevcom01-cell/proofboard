/**
 * Decides whether a URL path decodes. Next.js answers 500 before any route
 * runs when it does not, so the proxy answers 404 first.
 */
export function isDecodablePath(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}
