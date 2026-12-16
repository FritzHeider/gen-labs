export const STUDIO_SESSION_ENDPOINT = "/api/studio/session";

async function readRefusalFlag(
  res: Response,
  flag: "requiresStudioSession" | "requiresStudioAccessKey"
): Promise<boolean> {
  if (res.status !== 401) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  return body?.[flag] === true;
}

function requestStudioSession(accessKey?: string): Promise<Response> {
  if (accessKey === undefined) {
    return fetch(STUDIO_SESSION_ENDPOINT, { method: "POST", credentials: "same-origin" });
  }
  return fetch(STUDIO_SESSION_ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accessKey }),
  });
}

function askForStudioAccessKey(): string | null {
  if (typeof window === "undefined" || typeof window.prompt !== "function") return null;
  const entered = window.prompt("Enter the Studio access key to manage review links, comments and approvals:");
  return entered && entered.trim() ? entered.trim() : null;
}

/**
 * Obtains the Studio session cookie. When the server is configured with `STUDIO_ACCESS_KEY`, the
 * session endpoint refuses a bare request; the operator is then asked for the key once and the
 * request is repeated with it. Returns true when the cookie was issued.
 */
async function obtainStudioSession(): Promise<boolean> {
  const bare = await requestStudioSession();
  if (bare.ok) return true;
  if (!(await readRefusalFlag(bare, "requiresStudioAccessKey"))) return false;

  const accessKey = askForStudioAccessKey();
  if (!accessKey) return false;
  return (await requestStudioSession(accessKey)).ok;
}

/**
 * Called once when the Studio page loads. When no access key is configured and this browser has no
 * Studio session yet, it obtains one so the first Studio write is not refused and repeated. With an
 * access key configured it does nothing: the operator is asked for the key by `studioFetch` when a
 * Studio action first needs it. Failures are left to `studioFetch`, which recovers on demand.
 */
export async function primeStudioSession(): Promise<void> {
  try {
    const res = await fetch(STUDIO_SESSION_ENDPOINT, { method: "GET", credentials: "same-origin" });
    if (!res.ok) return;
    const state = (await res.json().catch(() => null)) as {
      active?: unknown;
      requiresStudioAccessKey?: unknown;
    } | null;
    if (!state || state.active === true || state.requiresStudioAccessKey === true) return;
    await requestStudioSession();
  } catch {
    // A network failure here is not an error for the page: `studioFetch` obtains the session on demand.
  }
}

/**
 * `fetch` for Studio-side share-link management and frame comment and approval writes. Those routes
 * refuse a request that has neither a share token nor the Studio session cookie; when that refusal
 * comes back, this obtains the cookie from the Studio session endpoint and repeats the request once.
 * Request bodies must be replayable (strings), which is what the Studio panels send.
 */
export async function studioFetch(input: string, init?: RequestInit): Promise<Response> {
  const first = await fetch(input, init);
  if (!(await readRefusalFlag(first, "requiresStudioSession"))) return first;
  if (!(await obtainStudioSession())) return first;
  return fetch(input, init);
}
