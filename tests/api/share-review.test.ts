import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { GET as listShareRoute, POST as createShareRoute } from "@/app/api/grids/[gridId]/share/route";
import { DELETE as deleteShareRoute } from "@/app/api/grids/[gridId]/share/[shareId]/route";
import { GET as getReviewRoute } from "@/app/api/review/[token]/route";
import { POST as verifyReviewRoute } from "@/app/api/review/[token]/verify/route";
import {
  GET as listCommentsRoute,
  POST as createCommentRoute,
} from "@/app/api/frames/[frameId]/comments/route";
import {
  PATCH as patchCommentRoute,
  DELETE as deleteCommentRoute,
} from "@/app/api/frames/[frameId]/comments/[commentId]/route";
import { PATCH as patchApprovalRoute } from "@/app/api/frames/[frameId]/approval/route";
import { POST as createStudioSessionRoute } from "@/app/api/studio/session/route";
import { prisma, createProject, createGrid, getGridById } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { useProviderStub } from "../support/provider-env";
import { makeCompletedGrid, post, removeGridMedia } from "../support/grid-test-helpers";

let projectId: string;

/** Studio session cookie header used by the share-management helpers; set in `beforeAll`. */
let studioHeaders: Record<string, string> = {};

const callCreateShare = (
  gridId: string,
  body?: unknown,
  raw?: string,
  headers: Record<string, string> = studioHeaders
) =>
  createShareRoute(
    new Request(`http://localhost:3000/api/grids/${gridId}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    }),
    { params: Promise.resolve({ gridId }) }
  );

const callListShare = (gridId: string, headers: Record<string, string> = studioHeaders) =>
  listShareRoute(new Request(`http://localhost:3000/api/grids/${gridId}/share`, { headers }), {
    params: Promise.resolve({ gridId }),
  });

const callDeleteShare = (
  gridId: string,
  shareId: string,
  headers: Record<string, string> = studioHeaders
) =>
  deleteShareRoute(
    new Request(`http://localhost:3000/api/grids/${gridId}/share/${shareId}`, {
      method: "DELETE",
      headers,
    }),
    { params: Promise.resolve({ gridId, shareId }) }
  );

const callGetReview = (token: string, headers: Record<string, string> = {}) =>
  getReviewRoute(new Request(`http://localhost:3000/api/review/${token}`, { headers }), {
    params: Promise.resolve({ token }),
  });

const callVerifyReview = (token: string, body?: unknown, raw?: string) =>
  verifyReviewRoute(post(`http://localhost:3000/api/review/${token}/verify`, body, raw), {
    params: Promise.resolve({ token }),
  });

const callListComments = (frameId: string, query = "") =>
  listCommentsRoute(new Request(`http://localhost:3000/api/frames/${frameId}/comments${query}`), {
    params: Promise.resolve({ frameId }),
  });

const callCreateComment = (
  frameId: string,
  body?: unknown,
  headers: Record<string, string> = {},
  raw?: string
) =>
  createCommentRoute(
    new Request(`http://localhost:3000/api/frames/${frameId}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    }),
    { params: Promise.resolve({ frameId }) }
  );

const callPatchComment = (
  frameId: string,
  commentId: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  patchCommentRoute(
    new Request(`http://localhost:3000/api/frames/${frameId}/comments/${commentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ frameId, commentId }) }
  );

const callDeleteComment = (
  frameId: string,
  commentId: string,
  headers: Record<string, string> = {}
) =>
  deleteCommentRoute(
    new Request(`http://localhost:3000/api/frames/${frameId}/comments/${commentId}`, {
      method: "DELETE",
      headers,
    }),
    { params: Promise.resolve({ frameId, commentId }) }
  );

const callPatchApproval = (
  frameId: string,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  patchApprovalRoute(
    new Request(`http://localhost:3000/api/frames/${frameId}/approval`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ frameId }) }
  );

const callStudioSession = (body?: unknown) =>
  createStudioSessionRoute(
    new Request("http://localhost:3000/api/studio/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );

/** Obtains the Studio session cookie the way the Studio UI does and returns it as a request header. */
async function studioSessionHeaders(accessKey?: string): Promise<Record<string, string>> {
  const res = await callStudioSession(accessKey === undefined ? undefined : { accessKey });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  expect(setCookie).toContain("gf_studio_session=");
  expect(setCookie.toLowerCase()).toContain("httponly");
  return { cookie: setCookie.split(";")[0] };
}

describe("Client Review Share Links & Frame Pin-Comments API (task 8.1)", { timeout: 120000 }, () => {
  useProviderStub();

  beforeAll(async () => {
    const project = await createProject({
      title: "Client Review Integration Project",
      studioBrand: "APEX PICTURES",
    });
    projectId = project.id;
    studioHeaders = await studioSessionHeaders();
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((g) => g.id));
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("creates, lists, and revokes share links without leaking passwordHash", async () => {
    const grid = await makeCompletedGrid(projectId);
    const otherGrid = await makeCompletedGrid(projectId);

    const openRes = await callCreateShare(grid.id, {});
    expect(openRes.status).toBe(201);
    const openJson = await openRes.json();
    expect(openJson.data.gridId).toBe(grid.id);
    expect(openJson.data.passwordProtected).toBe(false);
    expect(openJson.data.allowComment).toBe(true);
    expect("passwordHash" in openJson.data).toBe(false);

    const pwRes = await callCreateShare(grid.id, {
      password: "ReviewPassword99",
      allowComment: false,
      expiresInHours: 48,
    });
    expect(pwRes.status).toBe(201);
    const pwJson = await pwRes.json();
    expect(pwJson.data.passwordProtected).toBe(true);
    expect(pwJson.data.allowComment).toBe(false);
    expect(pwJson.data.expiresAt).toBeTruthy();
    expect("passwordHash" in pwJson.data).toBe(false);

    const listRes = await callListShare(grid.id);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.data).toHaveLength(2);

    // Cross-grid revocation is refused with 404
    const crossRevokeRes = await callDeleteShare(otherGrid.id, openJson.data.id);
    expect(crossRevokeRes.status).toBe(404);

    // Valid revocation removes the link
    const revokeRes = await callDeleteShare(grid.id, openJson.data.id);
    expect(revokeRes.status).toBe(200);
    expect((await callGetReview(openJson.data.token)).status).toBe(404);
  });

  it("validates share link creation preconditions (404, 409, 400)", async () => {
    const grid = await makeCompletedGrid(projectId);
    const generatingGrid = await createGrid({
      projectId,
      userPrompt: "Still generating",
      globalStyleJson: "{}",
      status: "generating",
    });

    expect((await callCreateShare("missing_grid", {})).status).toBe(404);
    expect((await callListShare("missing_grid")).status).toBe(404);
    expect((await callCreateShare(generatingGrid.id, {})).status).toBe(409);
    expect((await callCreateShare(grid.id, undefined, "{bad-json")).status).toBe(400);
    expect(
      (await callCreateShare(grid.id, { expiresAt: new Date(Date.now() - 60_000).toISOString() })).status
    ).toBe(400);
    expect((await callCreateShare(grid.id, { password: "" })).status).toBe(400);
  });

  it("enforces password protection, cookie/token unlock, sanitization, and expiry on /api/review/[token]", async () => {
    const grid = await makeCompletedGrid(projectId);

    // Unprotected link returns sanitized payload without internal prompts or secrets
    const openCreate = await (await callCreateShare(grid.id, {})).json();
    const openReviewRes = await callGetReview(openCreate.data.token);
    expect(openReviewRes.status).toBe(200);
    const openReviewJson = await openReviewRes.json();
    expect(openReviewJson.data.frames).toHaveLength(9);
    expect("passwordHash" in openReviewJson.data).toBe(false);
    expect("globalStyleJson" in openReviewJson.data.grid).toBe(false);
    expect("assetTokenIds" in openReviewJson.data.grid).toBe(false);
    expect("generationPrompt" in openReviewJson.data.frames[0]).toBe(false);

    // Password-protected link blocks frames when unauthenticated
    const pwCreate = await (await callCreateShare(grid.id, { password: "TopSecretPassword" })).json();
    const lockedRes = await callGetReview(pwCreate.data.token);
    expect(lockedRes.status).toBe(401);
    const lockedJson = await lockedRes.json();
    expect(lockedJson.requiresPassword).toBe(true);
    expect(lockedJson.meta.projectTitle).toBe("Client Review Integration Project");
    expect("gridId" in lockedJson.meta).toBe(false);
    expect(JSON.stringify(lockedJson)).not.toContain(grid.id);
    for (const frame of grid.frames) {
      expect(JSON.stringify(lockedJson)).not.toContain(frame.id);
    }
    expect("frames" in lockedJson).toBe(false);
    expect("data" in lockedJson).toBe(false);

    // Wrong password returns 401
    const wrongVerify = await callVerifyReview(pwCreate.data.token, { password: "WrongPassword" });
    expect(wrongVerify.status).toBe(401);

    // Correct password sets HttpOnly cookie and returns reviewAccessToken + frames
    const okVerify = await callVerifyReview(pwCreate.data.token, { password: "TopSecretPassword" });
    expect(okVerify.status).toBe(200);
    const setCookieHeader = okVerify.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain(`gf_review_${pwCreate.data.id}=`);
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    const okVerifyJson = await okVerify.json();
    expect(okVerifyJson.reviewAccessToken).toBeTruthy();
    expect(okVerifyJson.data.frames).toHaveLength(9);

    // Subsequent GET with x-review-token OR cookie succeeds
    expect(
      (await callGetReview(pwCreate.data.token, { "x-review-token": okVerifyJson.reviewAccessToken })).status
    ).toBe(200);
    const cookiePair = setCookieHeader.split(";")[0];
    expect((await callGetReview(pwCreate.data.token, { cookie: cookiePair })).status).toBe(200);

    // Expired link returns 410 on GET and POST /verify
    await prisma.shareLink.update({
      where: { id: pwCreate.data.id },
      data: { expiresAt: new Date(Date.now() - 5000) },
    });
    expect((await callGetReview(pwCreate.data.token, { cookie: cookiePair })).status).toBe(410);
    expect((await callVerifyReview(pwCreate.data.token, { password: "TopSecretPassword" })).status).toBe(410);
    expect((await callGetReview("unknown_review_token")).status).toBe(404);
  });

  it("supports studio and client spatial pin-comments, resolve/delete, approval toggles, and adversarial guardrails", async () => {
    const gridA = await makeCompletedGrid(projectId);
    const gridB = await makeCompletedGrid(projectId);
    const frameA1 = gridA.frames[0];
    const frameB1 = gridB.frames[0];
    const studio = await studioSessionHeaders();

    // Studio comment CRUD
    const studioCommentRes = await callCreateComment(
      frameA1.id,
      {
        authorName: "Director Sam",
        posX: 0.25,
        posY: 0.75,
        body: "Push lighting key warmer here",
      },
      studio
    );
    expect(studioCommentRes.status).toBe(201);
    const studioComment = (await studioCommentRes.json()).data;

    const listAll = await callListComments(frameA1.id);
    expect(listAll.status).toBe(200);
    expect((await listAll.json()).data).toHaveLength(1);
    const resolvedOnlyRes = await callListComments(frameA1.id, "?resolved=true");
    expect(resolvedOnlyRes.status).toBe(200);
    expect((await resolvedOnlyRes.json()).data).toEqual([]);
    expect((await callListComments(frameA1.id, "?resolved=bad")).status).toBe(400);

    // Resolve and update body
    const resolveRes = await callPatchComment(
      frameA1.id,
      studioComment.id,
      { resolved: true, body: "Key light adjusted to 3200K" },
      studio
    );
    expect(resolveRes.status).toBe(200);
    const resolvedData = (await resolveRes.json()).data;
    expect(resolvedData.resolved).toBe(true);
    expect(resolvedData.body).toBe("Key light adjusted to 3200K");

    // Cross-frame comment IDOR refused
    expect(
      (await callPatchComment(frameB1.id, studioComment.id, { resolved: false }, studio)).status
    ).toBe(404);
    expect((await callDeleteComment(frameB1.id, studioComment.id, studio)).status).toBe(404);

    // Out-of-bounds spatial coordinates refused
    expect(
      (
        await callCreateComment(
          frameA1.id,
          {
            authorName: "Client",
            posX: 1.5,
            posY: 0.5,
            body: "Too far right",
          },
          studio
        )
      ).status
    ).toBe(400);

    // Password-protected share link actions
    const pwShare = await (await callCreateShare(gridA.id, { password: "ClientPass" })).json();
    const verifyJson = await (await callVerifyReview(pwShare.data.token, { password: "ClientPass" })).json();
    const accessToken = verifyJson.reviewAccessToken as string;

    // Missing access token -> 401
    expect(
      (
        await callCreateComment(frameA1.id, {
          authorName: "Client",
          posX: 0.3,
          posY: 0.4,
          body: "Unauthenticated attempt",
          shareToken: pwShare.data.token,
        })
      ).status
    ).toBe(401);

    // Cross-grid IDOR using Grid A shareToken on Grid B frame -> 404
    expect(
      (
        await callCreateComment(
          frameB1.id,
          {
            authorName: "Client",
            posX: 0.3,
            posY: 0.4,
            body: "Wrong grid",
            shareToken: pwShare.data.token,
          },
          { "x-review-token": accessToken }
        )
      ).status
    ).toBe(404);

    // Authenticated client comment succeeds -> 201
    const clientCommentRes = await callCreateComment(
      frameA1.id,
      {
        authorName: "Client Dana",
        posX: 0.62,
        posY: 0.38,
        body: "Great framing on subject",
        shareToken: pwShare.data.token,
      },
      { "x-review-token": accessToken }
    );
    expect(clientCommentRes.status).toBe(201);

    // Disabled-comment link blocks comment (403) but still allows approval toggle (200)
    const noCommentShare = await (
      await callCreateShare(gridA.id, { allowComment: false })
    ).json();
    expect(
      (
        await callCreateComment(frameA1.id, {
          authorName: "Client",
          posX: 0.5,
          posY: 0.5,
          body: "Should be blocked",
          shareToken: noCommentShare.data.token,
        })
      ).status
    ).toBe(403);

    const approveRes = await callPatchApproval(frameA1.id, {
      approvalStatus: "approved",
      shareToken: noCommentShare.data.token,
    });
    expect(approveRes.status).toBe(200);
    expect((await approveRes.json()).data.approvalStatus).toBe("approved");

    const revisionRes = await callPatchApproval(
      gridA.frames[1].id,
      { approvalStatus: "revision_needed", shareToken: pwShare.data.token },
      { "x-review-token": accessToken }
    );
    expect(revisionRes.status).toBe(200);

    const refreshedGrid = await getGridById(gridA.id);
    expect(refreshedGrid?.frames[0].approvalStatus).toBe("approved");
    expect(refreshedGrid?.frames[1].approvalStatus).toBe("revision_needed");
    expect(refreshedGrid?.frames[0].comments).toHaveLength(2);

    // Delete studio comment
    expect((await callDeleteComment(frameA1.id, studioComment.id, studio)).status).toBe(200);
    expect((await (await callListComments(frameA1.id)).json()).data).toHaveLength(1);
  });

  it("refuses frame writes that omit shareToken unless the request holds a Studio session", async () => {
    const grid = await makeCompletedGrid(projectId);
    const frame = grid.frames[0];
    const studio = await studioSessionHeaders();
    const comment = { authorName: "Reviewer", posX: 0.5, posY: 0.5, body: "Dropped the share token" };

    const readOnlyShare = await (await callCreateShare(grid.id, { allowComment: false })).json();
    const lockedShare = await (await callCreateShare(grid.id, { password: "LockedPass" })).json();
    const expiredShare = await (await callCreateShare(grid.id, { expiresInHours: 1 })).json();
    await prisma.shareLink.update({
      where: { id: expiredShare.data.id },
      data: { expiresAt: new Date(Date.now() - 5000) },
    });

    // With the token, each link refuses the write for its own reason
    expect(
      (await callCreateComment(frame.id, { ...comment, shareToken: readOnlyShare.data.token })).status
    ).toBe(403);
    expect(
      (await callCreateComment(frame.id, { ...comment, shareToken: lockedShare.data.token })).status
    ).toBe(401);
    expect(
      (await callCreateComment(frame.id, { ...comment, shareToken: expiredShare.data.token })).status
    ).toBe(410);
    expect(
      (
        await callPatchApproval(frame.id, {
          approvalStatus: "approved",
          shareToken: lockedShare.data.token,
        })
      ).status
    ).toBe(401);
    expect(
      (
        await callPatchApproval(frame.id, {
          approvalStatus: "approved",
          shareToken: expiredShare.data.token,
        })
      ).status
    ).toBe(410);

    // Dropping the token no longer skips the checks: no Studio session -> 401, nothing written
    const bareComment = await callCreateComment(frame.id, comment);
    expect(bareComment.status).toBe(401);
    const bareCommentJson = await bareComment.json();
    expect(bareCommentJson.requiresStudioSession).toBe(true);
    expect("meta" in bareCommentJson).toBe(false);

    const bareApproval = await callPatchApproval(frame.id, { approvalStatus: "approved" });
    expect(bareApproval.status).toBe(401);
    expect((await bareApproval.json()).requiresStudioSession).toBe(true);

    // A review access token is not a Studio session, in a header or in the Studio cookie slot
    const verifyJson = await (await callVerifyReview(lockedShare.data.token, { password: "LockedPass" })).json();
    const accessToken = verifyJson.reviewAccessToken as string;
    expect((await callCreateComment(frame.id, comment, { "x-review-token": accessToken })).status).toBe(401);
    expect(
      (await callCreateComment(frame.id, comment, { cookie: `gf_studio_session=${accessToken}` })).status
    ).toBe(401);
    expect(
      (await callPatchApproval(frame.id, { approvalStatus: "approved" }, { cookie: "gf_studio_session=forged.sig" }))
        .status
    ).toBe(401);

    // The locked 401 for a tokened write does not name the grid either
    const lockedWrite = await callCreateComment(frame.id, { ...comment, shareToken: lockedShare.data.token });
    const lockedWriteJson = await lockedWrite.json();
    expect(lockedWriteJson.requiresPassword).toBe(true);
    expect(JSON.stringify(lockedWriteJson)).not.toContain(grid.id);

    const untouched = await getGridById(grid.id);
    expect(untouched?.frames[0].approvalStatus).toBe("pending");
    expect(untouched?.frames[0].comments).toHaveLength(0);

    // Studio flows keep working with the session cookie and no share token
    const studioComment = await callCreateComment(frame.id, comment, studio);
    expect(studioComment.status).toBe(201);
    const studioCommentId = (await studioComment.json()).data.id as string;
    expect((await callPatchApproval(frame.id, { approvalStatus: "approved" }, studio)).status).toBe(200);

    // Resolve / edit / delete are Studio-only: no session -> 401 and the comment survives
    expect((await callPatchComment(frame.id, studioCommentId, { resolved: true })).status).toBe(401);
    expect((await callDeleteComment(frame.id, studioCommentId)).status).toBe(401);
    expect(
      (await callDeleteComment(frame.id, studioCommentId, { "x-review-token": accessToken })).status
    ).toBe(401);
    const afterRefusals = await getGridById(grid.id);
    expect(afterRefusals?.frames[0].comments).toHaveLength(1);
    expect(afterRefusals?.frames[0].comments[0].resolved).toBe(false);

    expect((await callPatchComment(frame.id, studioCommentId, { resolved: true }, studio)).status).toBe(200);
    expect((await callDeleteComment(frame.id, studioCommentId, studio)).status).toBe(200);
  });

  it("keeps share-link management Studio-only: no session, no create, list, or revoke", async () => {
    const grid = await makeCompletedGrid(projectId);
    const existing = await (await callCreateShare(grid.id, { allowComment: false })).json();

    const create = await callCreateShare(grid.id, { allowComment: true }, undefined, {});
    expect(create.status).toBe(401);
    const createJson = await create.json();
    expect(createJson.requiresStudioSession).toBe(true);
    expect("data" in createJson).toBe(false);

    const list = await callListShare(grid.id, {});
    expect(list.status).toBe(401);
    expect(JSON.stringify(await list.json())).not.toContain(existing.data.token);

    expect((await callDeleteShare(grid.id, existing.data.id, {})).status).toBe(401);
    // An unknown grid is not distinguishable without a session either
    expect((await callCreateShare("missing_grid", {}, undefined, {})).status).toBe(401);
    expect(
      (await callCreateShare(grid.id, {}, undefined, { cookie: "gf_studio_session=forged.sig" })).status
    ).toBe(401);

    const links = await prisma.shareLink.findMany({ where: { gridId: grid.id } });
    expect(links).toHaveLength(1);
    expect(links[0].id).toBe(existing.data.id);
    expect(links[0].allowComment).toBe(false);
  });

  it("enforces a read-only link against a reviewer who calls the Studio API once STUDIO_ACCESS_KEY is set", async () => {
    const grid = await makeCompletedGrid(projectId);
    const readOnlyShare = await (await callCreateShare(grid.id, { allowComment: false })).json();
    const sessionIssuedWithoutKey = studioHeaders;
    const comment = { authorName: "Reviewer", posX: 0.5, posY: 0.5, body: "Read-only link" };
    const accessKey = "studio-operator-key-7f3a";
    const previousKey = process.env.STUDIO_ACCESS_KEY;
    process.env.STUDIO_ACCESS_KEY = accessKey;

    try {
      // Everything the reviewer learns comes from the review payload of the unlocked link
      const review = await (await callGetReview(readOnlyShare.data.token)).json();
      expect(review.data.allowComment).toBe(false);
      const reviewedGridId = review.data.grid.id as string;
      const reviewedFrameId = review.data.frames[0].id as string;

      // Route 1: ask the Studio session endpoint for the cookie -> refused without the key
      for (const body of [undefined, {}, { accessKey: "" }, { accessKey: "wrong-key" }, { accessKey: 42 }]) {
        const refused = await callStudioSession(body);
        expect(refused.status).toBe(401);
        expect((await refused.json()).requiresStudioAccessKey).toBe(true);
        expect(refused.headers.get("set-cookie")).toBeNull();
      }
      // A session issued before the key was configured is no longer accepted
      expect((await callCreateComment(reviewedFrameId, comment, sessionIssuedWithoutKey)).status).toBe(401);
      expect(
        (await callPatchApproval(reviewedFrameId, { approvalStatus: "approved" }, sessionIssuedWithoutKey)).status
      ).toBe(401);

      // Route 2: mint a commenting link for the same grid -> refused, with or without the stale session
      expect((await callCreateShare(reviewedGridId, { allowComment: true }, undefined, {})).status).toBe(401);
      expect(
        (await callCreateShare(reviewedGridId, { allowComment: true }, undefined, sessionIssuedWithoutKey)).status
      ).toBe(401);
      expect((await callListShare(reviewedGridId, sessionIssuedWithoutKey)).status).toBe(401);

      // The link's own token still refuses comments
      expect(
        (await callCreateComment(reviewedFrameId, { ...comment, shareToken: readOnlyShare.data.token })).status
      ).toBe(403);

      const untouched = await getGridById(grid.id);
      expect(untouched?.frames[0].approvalStatus).toBe("pending");
      expect(untouched?.frames[0].comments).toHaveLength(0);
      expect(await prisma.shareLink.count({ where: { gridId: grid.id } })).toBe(1);

      // The operator presents the key and keeps full Studio access
      const operator = await studioSessionHeaders(accessKey);
      expect((await callCreateComment(reviewedFrameId, comment, operator)).status).toBe(201);
      expect((await callPatchApproval(reviewedFrameId, { approvalStatus: "approved" }, operator)).status).toBe(200);
      expect((await callCreateShare(grid.id, { allowComment: true }, undefined, operator)).status).toBe(201);
      expect((await (await callListShare(grid.id, operator)).json()).data).toHaveLength(2);

      // Rotating the key ends the operator's session
      process.env.STUDIO_ACCESS_KEY = "rotated-operator-key";
      expect((await callListShare(grid.id, operator)).status).toBe(401);
    } finally {
      if (previousKey === undefined) {
        delete process.env.STUDIO_ACCESS_KEY;
      } else {
        process.env.STUDIO_ACCESS_KEY = previousKey;
      }
    }
  });
});
