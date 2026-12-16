export const STUDIO_SESSION_ENDPOINT = "/api/studio/session";

async function needsStudioSession(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { requiresStudioSession?: unknown } | null;
  return body?.requiresStudioSession === true;
}

/**
 * `fetch` for Studio-side frame comment and approval writes. Those routes refuse a request that has
 * neither a share token nor the Studio session cookie; when that refusal comes back, this obtains
 * the cookie from the Studio session endpoint and repeats the request once. Request bodies must be
 * replayable (strings), which is what the Studio panels send.
 */
export async function studioFetch(input: string, init?: RequestInit): Promise<Response> {
  const first = await fetch(input, init);
  if (!(await needsStudioSession(first))) return first;

  const session = await fetch(STUDIO_SESSION_ENDPOINT, { method: "POST", credentials: "same-origin" });
  if (!session.ok) return first;
  return fetch(input, init);
}
