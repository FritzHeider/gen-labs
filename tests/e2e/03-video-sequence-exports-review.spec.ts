import { expect, test } from "@playwright/test";
import {
  attachErrorTracker,
  generateGridAndWait,
  readDownloadBuffer,
  resetProviderStub,
} from "./helpers/studio-helpers";

test.describe("GridForge Studio V2 — Video Sequence, Foley Audio, Studio Exports & Client Review", () => {
  test.beforeEach(async ({ request }) => {
    await resetProviderStub(request);
  });

  test("renders multi-clip sequence with Foley audio, exports PDF/MP4/EDL/FCPXML, and persists client pin-comments", async ({
    page,
  }) => {
    const errors = attachErrorTracker(page);
    await page.goto("/");

    await generateGridAndWait(
      page,
      "Submarine captain peering through brass periscope inside a dimly lit control room"
    );

    // 1. Multi-Clip Video Sequence + AI Foley Audio
    await expect(page.getByTestId("sequence-panel")).toBeVisible();
    await page.getByTestId("sequence-preset-key-beats").click();
    await expect(page.getByTestId("sequence-timeline")).toBeVisible();
    await expect(page.getByTestId("sequence-timeline-ruler")).toBeVisible();

    await page.getByTestId("sequence-track-foley-toggle").click();
    await expect(page.getByTestId("sequence-foley-checkbox")).toBeChecked();
    await page
      .getByTestId("sequence-foley-prompt")
      .fill("Deep hull creaks, sonar pings, and muted water pressure");

    const seqResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/videos/sequence") && res.request().method() === "POST"
    );
    await page.getByTestId("sequence-submit").click();
    expect((await seqResponsePromise).status()).toBe(202);

    await expect(page.getByTestId("sequence-audio-badge")).toContainText("Foley Audio", {
      timeout: 45_000,
    });
    const seqPlayer = page.getByTestId("sequence-player");
    await expect(seqPlayer).toBeVisible();
    await expect
      .poll(() =>
        seqPlayer.evaluate((video) => {
          const v = video as HTMLVideoElement;
          return v.readyState >= 1 && Number.isFinite(v.duration) && v.duration > 0;
        })
      )
      .toBe(true);

    // 2. 1-Click PDF / MP4 / .edl / .fcpxml Quick Exports
    const pdfDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("quick-export-pdf").click();
    const pdfBytes = await readDownloadBuffer(await pdfDownloadPromise);
    expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const mp4DownloadPromise = page.waitForEvent("download");
    await page.getByTestId("quick-export-mp4").click();
    const mp4Bytes = await readDownloadBuffer(await mp4DownloadPromise);
    expect(mp4Bytes.includes(Buffer.from("ftyp"))).toBe(true);

    const edlDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("quick-export-edl").click();
    const edlText = (await readDownloadBuffer(await edlDownloadPromise)).toString("utf8");
    expect(edlText).toContain("FCM: NON-DROP FRAME");

    const fcpxmlDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("quick-export-fcpxml").click();
    const fcpxmlText = (await readDownloadBuffer(await fcpxmlDownloadPromise)).toString("utf8");
    expect(fcpxmlText).toContain('<fcpxml version="1.10">');

    // Also inspect PDF -> Animatic/NLE modal workflow
    await page.getByTestId("grid-export-pdf-open").click();
    await expect(page.getByTestId("export-pdf-modal")).toBeVisible();
    await page.getByTestId("export-tab-animatic").click();
    await expect(page.getByTestId("export-animatic-modal")).toBeVisible();

    await page.getByTestId("animatic-nle-inspect-edl").click();
    await expect(page.getByTestId("animatic-nle-raw-preview")).toContainText("FCM: NON-DROP FRAME");
    await page.getByTestId("animatic-nle-inspect-fcpxml").click();
    await expect(page.getByTestId("animatic-nle-raw-preview")).toContainText('<fcpxml version="1.10">');

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("export-animatic-modal")).toBeHidden();

    // 3. Client Review Share Link + Spatial Pin-Comments + Approval
    await page.getByTestId("grid-share-open").click();
    await expect(page.getByTestId("share-review-modal")).toBeVisible();

    const sharePromise = page.waitForResponse(
      // The first Studio write in a fresh browser is answered 401 until `studioFetch` obtains the
      // Studio session and repeats it; the create result is the response that follows.
      (res) => res.url().includes("/share") && res.request().method() === "POST" && res.status() !== 401
    );
    await page.getByTestId("share-create-submit").click();
    expect((await sharePromise).status()).toBe(201);

    const openLink = page.locator('[data-testid^="share-open-"]').first();
    await expect(openLink).toBeVisible();
    const reviewHref = await openLink.getAttribute("href");
    expect(reviewHref).toMatch(/^\/review\/.+/);

    await page.goto(reviewHref!);
    await expect(page.getByTestId("review-workspace")).toBeVisible();

    await page.getByTestId("review-author-input").fill("E2E Client Reviewer");
    await page.getByTestId("review-tile-1").click();

    const stage = page.getByTestId("review-inspector-stage");
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    await stage.click({
      position: {
        x: Math.round(stageBox!.width * 0.42),
        y: Math.round(stageBox!.height * 0.58),
      },
    });
    await expect(page.getByTestId("review-draft-pin")).toBeVisible();

    await page.getByTestId("review-comment-input").fill("Boost rim light along periscope brass");
    const commentPromise = page.waitForResponse(
      (res) => res.url().includes("/comments") && res.request().method() === "POST"
    );
    await page.getByTestId("review-comment-submit").click();
    expect((await commentPromise).status()).toBe(201);

    const approvePromise = page.waitForResponse(
      (res) => res.url().includes("/approval") && res.request().method() === "PATCH"
    );
    await page.getByTestId("review-approve-1").click();
    expect((await approvePromise).status()).toBe(200);

    // Reload review workspace to confirm persistence
    await page.reload();
    await expect(page.getByTestId("review-workspace")).toBeVisible();
    await page.getByTestId("review-tile-1").click();
    await expect(page.getByTestId("review-inspector")).toContainText(
      "Boost rim light along periscope brass"
    );
    await expect(page.getByTestId("review-workspace")).toContainText("Approved: 1/9");

    // Verify review drawer back in main studio
    await page.goto("/");
    const openGridBtn = page.locator('[data-testid^="project-grid-open-"]').first();
    await expect(openGridBtn).toBeVisible();
    await openGridBtn.click();
    await expect(page.getByTestId("grid-approval-badge-1")).toHaveText("Approved");

    await page.getByTestId("grid-review-drawer-open").click();
    await expect(page.getByTestId("client-review-drawer")).toBeVisible();
    await expect(page.getByTestId("review-drawer-feed")).toContainText(
      "Boost rim light along periscope brass"
    );

    errors.assertNoErrors();
  });
});
