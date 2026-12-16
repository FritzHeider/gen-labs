import { describe, it, expect, afterEach, vi } from "vitest";
import {
  STUDIO_SESSION_COOKIE,
  hasStudioSession,
  signReviewAccessToken,
  isStudioAccessKeyRequired,
  signStudioSessionToken,
  verifyStudioAccessKey,
  verifyStudioSessionToken,
} from "@/lib/review/share-auth";
import { STUDIO_SESSION_ENDPOINT, primeStudioSession, studioFetch } from "@/lib/review/studio-fetch";
import { GET as studioSessionStatusRoute, POST as studioSessionRoute } from "@/app/api/studio/session/route";

const withCookie = (value: string) =>
  new Request("http://localhost:3000/api/frames/f1/approval", {
    headers: { cookie: `other=1; ${STUDIO_SESSION_COOKIE}=${value}` },
  });

describe("Studio session token", () => {
  it("accepts its own signed token and rejects tampered, expired, foreign, and missing ones", () => {
    const token = signStudioSessionToken();
    expect(verifyStudioSessionToken(token)).toBe(true);
    expect(hasStudioSession(withCookie(token))).toBe(true);

    const [payload, signature] = token.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ k: "studio", exp: 9999999999 }), "utf8").toString("base64url");
    expect(verifyStudioSessionToken(`${forgedPayload}.${signature}`)).toBe(false);
    expect(verifyStudioSessionToken(`${payload}.${signature.slice(0, -2)}xx`)).toBe(false);
    expect(verifyStudioSessionToken(signStudioSessionToken(-10))).toBe(false);
    expect(verifyStudioSessionToken(payload)).toBe(false);
    expect(verifyStudioSessionToken("")).toBe(false);
    expect(verifyStudioSessionToken(null)).toBe(false);

    // A review access token for a share link is not a Studio session
    const reviewToken = signReviewAccessToken({ id: "share_1", passwordHash: "scrypt$aa$bb" });
    expect(verifyStudioSessionToken(reviewToken)).toBe(false);
    expect(hasStudioSession(withCookie(reviewToken))).toBe(false);

    expect(hasStudioSession(new Request("http://localhost:3000/api/frames/f1/approval"))).toBe(false);
  });
});

describe("Studio access key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is not required and never verifies when STUDIO_ACCESS_KEY is unset or blank", () => {
    vi.stubEnv("STUDIO_ACCESS_KEY", "");
    expect(isStudioAccessKeyRequired()).toBe(false);
    expect(verifyStudioAccessKey("")).toBe(false);
    expect(verifyStudioAccessKey("anything")).toBe(false);

    vi.stubEnv("STUDIO_ACCESS_KEY", "   ");
    expect(isStudioAccessKeyRequired()).toBe(false);
    expect(verifyStudioAccessKey("   ")).toBe(false);
  });

  it("verifies only the configured key and binds issued sessions to it", () => {
    const openSession = signStudioSessionToken();

    vi.stubEnv("STUDIO_ACCESS_KEY", "operator-key-1");
    expect(isStudioAccessKeyRequired()).toBe(true);
    expect(verifyStudioAccessKey("operator-key-1")).toBe(true);
    expect(verifyStudioAccessKey(" operator-key-1 ")).toBe(true);
    expect(verifyStudioAccessKey("operator-key-2")).toBe(false);
    expect(verifyStudioAccessKey("operator-key-")).toBe(false);
    expect(verifyStudioAccessKey("")).toBe(false);
    expect(verifyStudioAccessKey(undefined)).toBe(false);
    expect(verifyStudioAccessKey({ accessKey: "operator-key-1" })).toBe(false);

    // A session issued while no key was configured stops working once one is
    expect(verifyStudioSessionToken(openSession)).toBe(false);
    const keyedSession = signStudioSessionToken();
    expect(verifyStudioSessionToken(keyedSession)).toBe(true);

    // Rotating or removing the key invalidates sessions issued under it
    vi.stubEnv("STUDIO_ACCESS_KEY", "operator-key-2");
    expect(verifyStudioSessionToken(keyedSession)).toBe(false);
    vi.stubEnv("STUDIO_ACCESS_KEY", "");
    expect(verifyStudioSessionToken(keyedSession)).toBe(false);
    expect(verifyStudioSessionToken(openSession)).toBe(true);
  });
});

describe("studioFetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("passes a successful response through without asking for a session", async () => {
    const fetchMock = vi.fn(async () => json(200, { success: true }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await studioFetch("/api/frames/f1/approval", { method: "PATCH", body: "{}" });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("obtains the Studio session and repeats the request once when the route asks for it", async () => {
    const init = { method: "PATCH", body: JSON.stringify({ approvalStatus: "approved" }) };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: "session", requiresStudioSession: true }))
      .mockResolvedValueOnce(json(200, { success: true }))
      .mockResolvedValueOnce(json(200, { success: true, data: { approvalStatus: "approved" } }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await studioFetch("/api/frames/f1/approval", init);
    expect(res.status).toBe(200);
    expect((await res.json()).data.approvalStatus).toBe("approved");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]).toEqual(["/api/frames/f1/approval", init]);
    expect(fetchMock.mock.calls[1][0]).toBe(STUDIO_SESSION_ENDPOINT);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST" });
    expect(fetchMock.mock.calls[2]).toEqual(["/api/frames/f1/approval", init]);
  });

  it("does not retry other 401s and returns the refusal when the session cannot be obtained", async () => {
    const passwordMock = vi.fn(async () => json(401, { error: "locked", requiresPassword: true }));
    vi.stubGlobal("fetch", passwordMock);
    const locked = await studioFetch("/api/frames/f1/comments", { method: "POST", body: "{}" });
    expect(locked.status).toBe(401);
    expect((await locked.json()).requiresPassword).toBe(true);
    expect(passwordMock).toHaveBeenCalledTimes(1);

    const failingMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: "session", requiresStudioSession: true }))
      .mockResolvedValueOnce(json(500, { error: "down" }));
    vi.stubGlobal("fetch", failingMock);
    const refused = await studioFetch("/api/frames/f1/comments", { method: "POST", body: "{}" });
    expect(refused.status).toBe(401);
    expect((await refused.json()).requiresStudioSession).toBe(true);
    expect(failingMock).toHaveBeenCalledTimes(2);
  });

  it("asks the operator for the Studio access key when the session endpoint requires one", async () => {
    const init = { method: "POST", body: JSON.stringify({ allowComment: true }) };
    const promptMock = vi.fn(() => "  operator-key-1  ");
    vi.stubGlobal("window", { prompt: promptMock });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: "session", requiresStudioSession: true }))
      .mockResolvedValueOnce(json(401, { error: "key", requiresStudioAccessKey: true }))
      .mockResolvedValueOnce(json(200, { success: true }))
      .mockResolvedValueOnce(json(201, { success: true, data: { id: "share_1" } }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await studioFetch("/api/grids/g1/share", init);
    expect(res.status).toBe(201);
    expect(promptMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls[1][0]).toBe(STUDIO_SESSION_ENDPOINT);
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
    expect(fetchMock.mock.calls[2][0]).toBe(STUDIO_SESSION_ENDPOINT);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ accessKey: "operator-key-1" });
    expect(fetchMock.mock.calls[3]).toEqual(["/api/grids/g1/share", init]);
  });

  it("returns the refusal when the key prompt is dismissed, the key is wrong, or there is no window", async () => {
    const refusal = () => json(401, { error: "session", requiresStudioSession: true });
    const keyRequired = () => json(401, { error: "key", requiresStudioAccessKey: true });

    vi.stubGlobal("window", { prompt: vi.fn(() => null) });
    const dismissedMock = vi.fn().mockResolvedValueOnce(refusal()).mockResolvedValueOnce(keyRequired());
    vi.stubGlobal("fetch", dismissedMock);
    const dismissed = await studioFetch("/api/grids/g1/share", { method: "GET" });
    expect(dismissed.status).toBe(401);
    expect((await dismissed.json()).requiresStudioSession).toBe(true);
    expect(dismissedMock).toHaveBeenCalledTimes(2);

    vi.stubGlobal("window", { prompt: vi.fn(() => "wrong-key") });
    const wrongMock = vi
      .fn()
      .mockResolvedValueOnce(refusal())
      .mockResolvedValueOnce(keyRequired())
      .mockResolvedValueOnce(keyRequired());
    vi.stubGlobal("fetch", wrongMock);
    const wrong = await studioFetch("/api/grids/g1/share", { method: "GET" });
    expect(wrong.status).toBe(401);
    expect(wrongMock).toHaveBeenCalledTimes(3);

    vi.unstubAllGlobals();
    const headlessMock = vi.fn().mockResolvedValueOnce(refusal()).mockResolvedValueOnce(keyRequired());
    vi.stubGlobal("fetch", headlessMock);
    const headless = await studioFetch("/api/grids/g1/share", { method: "GET" });
    expect(headless.status).toBe(401);
    expect(headlessMock).toHaveBeenCalledTimes(2);
  });
});

describe("primeStudioSession", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("obtains the session when none is active and no access key is required", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(200, { active: false, requiresStudioAccessKey: false }))
      .mockResolvedValueOnce(json(200, { success: true }));
    vi.stubGlobal("fetch", fetchMock);

    await primeStudioSession();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]).toEqual([STUDIO_SESSION_ENDPOINT, { method: "GET", credentials: "same-origin" }]);
    expect(fetchMock.mock.calls[1]).toEqual([STUDIO_SESSION_ENDPOINT, { method: "POST", credentials: "same-origin" }]);
  });

  it("does not request a session when one is active, a key is required, or the status call fails", async () => {
    for (const first of [
      () => Promise.resolve(json(200, { active: true, requiresStudioAccessKey: false })),
      () => Promise.resolve(json(200, { active: false, requiresStudioAccessKey: true })),
      () => Promise.resolve(json(500, { error: "down" })),
      () => Promise.reject(new Error("network down")),
    ]) {
      const fetchMock = vi.fn(first);
      vi.stubGlobal("fetch", fetchMock);
      await expect(primeStudioSession()).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});

describe("GET /api/studio/session", () => {
  const previousKey = process.env.STUDIO_ACCESS_KEY;
  afterEach(() => {
    if (previousKey === undefined) delete process.env.STUDIO_ACCESS_KEY;
    else process.env.STUDIO_ACCESS_KEY = previousKey;
  });

  const status = async (cookie?: string) => {
    const res = await studioSessionStatusRoute(
      new Request("http://localhost:3000/api/studio/session", { headers: cookie ? { cookie } : {} })
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { active: boolean; requiresStudioAccessKey: boolean };
  };

  it("reports the session and key state without issuing a cookie", async () => {
    delete process.env.STUDIO_ACCESS_KEY;
    expect(await status()).toEqual({ active: false, requiresStudioAccessKey: false });
    expect(await status("gf_studio_session=forged.value")).toEqual({ active: false, requiresStudioAccessKey: false });

    const issued = await studioSessionRoute(new Request("http://localhost:3000/api/studio/session", { method: "POST" }));
    const cookie = (issued.headers.get("set-cookie") ?? "").split(";")[0];
    expect(cookie.startsWith("gf_studio_session=")).toBe(true);
    expect(await status(cookie)).toEqual({ active: true, requiresStudioAccessKey: false });

    process.env.STUDIO_ACCESS_KEY = "operator-key-for-status-test";
    const keyed = await status(cookie);
    expect(keyed.requiresStudioAccessKey).toBe(true);
    expect(keyed.active).toBe(false);
    const res = await studioSessionStatusRoute(new Request("http://localhost:3000/api/studio/session"));
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
