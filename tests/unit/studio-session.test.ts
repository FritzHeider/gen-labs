import { describe, it, expect, afterEach, vi } from "vitest";
import {
  STUDIO_SESSION_COOKIE,
  hasStudioSession,
  signReviewAccessToken,
  signStudioSessionToken,
  verifyStudioSessionToken,
} from "@/lib/review/share-auth";
import { STUDIO_SESSION_ENDPOINT, studioFetch } from "@/lib/review/studio-fetch";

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
});
