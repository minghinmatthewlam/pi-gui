/**
 * Browser navigation policy: the workbench Browser opens any http(s) page, in full access
 * without a confirmation. Only non-web schemes and URLs carrying credentials are refused;
 * `file:`, `javascript:` and `data:` would bypass the page sandbox or leak local files.
 */
export function normalizeBrowserUrl(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  // A bare host:port such as "localhost:3000" is not a scheme; only "scheme://" is kept.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password) return undefined;
  return url.toString();
}

/** True for URLs the Browser guest may load or navigate to. */
export function isAllowedBrowserUrl(value: string): boolean {
  return normalizeBrowserUrl(value) !== undefined;
}
