/**
 * HiBox (the Fusebox proxy behind the `hibox` provider) serves its own dashboard at the root
 * of the address it answers model requests on: accounts, client keys with their limits,
 * models, usage, the config editor. The app shows that dashboard instead of rebuilding it.
 *
 * The dashboard asks for the management key itself and keeps it in its own storage, under
 * its own origin. The app never reads, stores or sends that key.
 */

/** The provider id whose dashboard the Hibox page shows. */
export const HIBOX_PROVIDER = "hibox";

type ProviderAddress = { id: string; baseUrl?: string | null };

/**
 * The dashboard address of a provider's base URL: the same scheme, host and port, at `/`.
 * A base URL ends in the API path (`/v1`); the dashboard is not under it. Anything that is
 * not plain http(s), or carries credentials in the address, has no dashboard to show.
 */
export function dashboardUrl(baseUrl: string | null | undefined): string | null {
  if (!baseUrl) return null;
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return `${url.origin}/`;
}

/** The dashboard of the `hibox` provider among the configured ones, or null when there is none. */
export function hiboxDashboard(providers: ProviderAddress[] | null | undefined): string | null {
  const provider = providers?.find((p) => p.id === HIBOX_PROVIDER);
  return dashboardUrl(provider?.baseUrl);
}

/**
 * What the frame may do. Scripts and its own origin's storage (the dashboard is a script app
 * that remembers its sign-in), forms, dialogs, downloads of setup files, and new windows for
 * a provider's sign-in page. Not listed, so refused: navigating the app itself away.
 */
export const DASHBOARD_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups";
