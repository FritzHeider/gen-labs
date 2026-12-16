import { describe, it, expect } from "vitest";
import {
  CreateFrameCommentRequestSchema,
  CreateShareLinkRequestSchema,
  UpdateFrameApprovalRequestSchema,
  UpdateFrameCommentRequestSchema,
  VerifyReviewPasswordSchema,
  extractReviewAccessToken,
  hashSharePassword,
  reviewCookieName,
  signReviewAccessToken,
  verifyReviewAccessToken,
  verifySharePassword,
} from "@/lib/review";

describe("Share Review Auth & Validation Unit Tests (task 8.1)", () => {
  describe("scrypt password hashing & verification", () => {
    it("hashes and verifies matching passwords in constant time", () => {
      const hash = hashSharePassword("StudioSecret!2026");
      expect(hash.startsWith("scrypt$")).toBe(true);
      expect(hash.split("$")).toHaveLength(3);

      // Unique salt per hash
      const hash2 = hashSharePassword("StudioSecret!2026");
      expect(hash2).not.toBe(hash);

      expect(verifySharePassword("StudioSecret!2026", hash)).toBe(true);
      expect(verifySharePassword("WrongPassword", hash)).toBe(false);
      expect(verifySharePassword("", hash)).toBe(false);
    });

    it("rejects malformed or tampered stored hashes", () => {
      expect(verifySharePassword("abc", "")).toBe(false);
      expect(verifySharePassword("abc", "plaintext")).toBe(false);
      expect(verifySharePassword("abc", "scrypt$short$deadbeef")).toBe(false);
      expect(verifySharePassword("abc", "bcrypt$00112233445566778899aabbccddeeff$00")).toBe(false);
    });
  });

  describe("HMAC review access tokens & cookie extraction", () => {
    const shareLink = { id: "share_123", passwordHash: "scrypt$salt$hashvalue" };

    it("signs and verifies valid tokens", () => {
      const token = signReviewAccessToken(shareLink, 3600);
      expect(verifyReviewAccessToken(token, shareLink)).toBe(true);
    });

    it("rejects expired, tampered, cross-link, or password-rotated tokens", () => {
      const expired = signReviewAccessToken(shareLink, -10);
      expect(verifyReviewAccessToken(expired, shareLink)).toBe(false);

      const valid = signReviewAccessToken(shareLink, 3600);
      const [payloadPart, sigPart] = valid.split(".");
      const tamperedSig = `${payloadPart}.${sigPart.slice(0, -1)}${sigPart.endsWith("A") ? "B" : "A"}`;
      expect(verifyReviewAccessToken(tamperedSig, shareLink)).toBe(false);

      const tamperedPayload = `e30.${sigPart}`;
      expect(verifyReviewAccessToken(tamperedPayload, shareLink)).toBe(false);

      expect(verifyReviewAccessToken(valid, { ...shareLink, id: "share_other" })).toBe(false);
      expect(verifyReviewAccessToken(valid, { ...shareLink, passwordHash: "scrypt$salt$rotated" })).toBe(false);
      expect(verifyReviewAccessToken("", shareLink)).toBe(false);
      expect(verifyReviewAccessToken(null, shareLink)).toBe(false);
    });

    it("extracts tokens from header, bearer, or scoped cookie", () => {
      const cookieName = reviewCookieName("share_abc");
      const reqHeader = new Request("http://localhost/api/review/t", {
        headers: { "x-review-token": "hdr_tok" },
      });
      expect(extractReviewAccessToken(reqHeader, "share_abc")).toBe("hdr_tok");

      const reqBearer = new Request("http://localhost/api/review/t", {
        headers: { authorization: "Bearer bearer_tok" },
      });
      expect(extractReviewAccessToken(reqBearer, "share_abc")).toBe("bearer_tok");

      const reqCookie = new Request("http://localhost/api/review/t", {
        headers: { cookie: `other=1; ${cookieName}=cookie_tok%2E123; foo=bar` },
      });
      expect(extractReviewAccessToken(reqCookie, "share_abc")).toBe("cookie_tok.123");
    });
  });

  describe("Zod schemas", () => {
    it("validates CreateShareLinkRequestSchema", () => {
      expect(CreateShareLinkRequestSchema.parse({})).toEqual({ allowComment: true });

      const future = new Date(Date.now() + 3600_000).toISOString();
      expect(CreateShareLinkRequestSchema.safeParse({ expiresAt: future }).success).toBe(true);
      expect(CreateShareLinkRequestSchema.safeParse({ expiresInHours: 48, allowComment: false }).success).toBe(true);

      // Rejects past expiry, empty password, both expiry fields, and unknown keys
      expect(
        CreateShareLinkRequestSchema.safeParse({ expiresAt: new Date(Date.now() - 1000).toISOString() }).success
      ).toBe(false);
      expect(CreateShareLinkRequestSchema.safeParse({ password: "" }).success).toBe(false);
      expect(
        CreateShareLinkRequestSchema.safeParse({ expiresInHours: 10, expiresAt: future }).success
      ).toBe(false);
      expect(CreateShareLinkRequestSchema.safeParse({ extraField: true }).success).toBe(false);
    });

    it("validates VerifyReviewPasswordSchema", () => {
      expect(VerifyReviewPasswordSchema.safeParse({ password: "secret" }).success).toBe(true);
      expect(VerifyReviewPasswordSchema.safeParse({ password: "" }).success).toBe(false);
      expect(VerifyReviewPasswordSchema.safeParse({ password: "secret", extra: 1 }).success).toBe(false);
    });

    it("validates CreateFrameCommentRequestSchema bounds and fields", () => {
      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "Alice",
          posX: 0,
          posY: 1,
          body: "Tighten crop",
        }).success
      ).toBe(true);

      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "Alice",
          posX: -0.01,
          posY: 0.5,
          body: "Out of bounds",
        }).success
      ).toBe(false);

      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "Alice",
          posX: 0.5,
          posY: 1.01,
          body: "Out of bounds",
        }).success
      ).toBe(false);

      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "Alice",
          posX: Number.NaN,
          posY: 0.5,
          body: "NaN",
        }).success
      ).toBe(false);

      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "   ",
          posX: 0.5,
          posY: 0.5,
          body: "Empty author",
        }).success
      ).toBe(false);

      expect(
        CreateFrameCommentRequestSchema.safeParse({
          authorName: "Alice",
          posX: 0.5,
          posY: 0.5,
          body: "Valid",
          unknownKey: "nope",
        }).success
      ).toBe(false);
    });

    it("validates UpdateFrameCommentRequestSchema and UpdateFrameApprovalRequestSchema", () => {
      expect(UpdateFrameCommentRequestSchema.safeParse({}).success).toBe(false);
      expect(UpdateFrameCommentRequestSchema.safeParse({ resolved: true }).success).toBe(true);
      expect(UpdateFrameCommentRequestSchema.safeParse({ body: "Updated text" }).success).toBe(true);
      expect(UpdateFrameCommentRequestSchema.safeParse({ body: "  " }).success).toBe(false);

      expect(UpdateFrameApprovalRequestSchema.safeParse({ approvalStatus: "approved" }).success).toBe(true);
      expect(UpdateFrameApprovalRequestSchema.safeParse({ approvalStatus: "revision_needed" }).success).toBe(true);
      expect(UpdateFrameApprovalRequestSchema.safeParse({ approvalStatus: "pending" }).success).toBe(true);
      expect(UpdateFrameApprovalRequestSchema.safeParse({ approvalStatus: "rejected" }).success).toBe(false);
    });
  });
});
