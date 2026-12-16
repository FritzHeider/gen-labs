import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BUILD_STAMP_FILE,
  computeBuildFingerprint,
  staleBuildReason,
  writeBuildStamp,
} from "../support/e2e-build-fingerprint";

let root: string;

function write(rel: string, content: string): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** What `next build` leaves behind as far as the harness is concerned: a fresh BUILD_ID. */
function fakeBuild(buildId: string): void {
  write(".next/BUILD_ID", buildId);
}

describe("E2E harness build freshness (task 10.1)", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-build-fingerprint-"));
    write("src/app/page.tsx", "export default function Page() { return null; }\n");
    write("src/lib/grids/reorder.ts", "export const swap = (a: number, b: number) => [b, a];\n");
    write("package.json", '{"name":"fixture"}\n');
    write("next.config.ts", "export default {};\n");
    write("prisma/schema.prisma", "model Grid { id String @id }\n");
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("asks for a build when there is none, and reuses a build stamped from the same sources", () => {
    expect(staleBuildReason(root, {})).toBe("no production build found");

    fakeBuild("build-1");
    writeBuildStamp(root, {});
    expect(staleBuildReason(root, {})).toBeNull();
    // Unrelated files do not invalidate the bundle
    write("public/media/grids/abc/tile_1.png", "not a build input");
    write("tests/e2e/extra.spec.ts", "not a build input");
    expect(staleBuildReason(root, {})).toBeNull();
  });

  it("rebuilds an existing .next that the harness did not build", () => {
    fakeBuild("built-by-npm-run-build");
    expect(fs.existsSync(path.join(root, ".next", BUILD_STAMP_FILE))).toBe(false);
    expect(staleBuildReason(root, {})).toBe("existing build was not made by the E2E harness");

    write(`.next/${BUILD_STAMP_FILE}`, "{not json");
    expect(staleBuildReason(root, {})).toBe("existing build was not made by the E2E harness");
  });

  it("rebuilds after a source file is edited, added, removed or renamed", () => {
    fakeBuild("build-1");
    writeBuildStamp(root, {});
    const stale = "source files or build settings changed since the last build";

    write("src/lib/grids/reorder.ts", "export const swap = (a: number, b: number) => [a, b];\n");
    expect(staleBuildReason(root, {})).toBe(stale);

    writeBuildStamp(root, {});
    expect(staleBuildReason(root, {})).toBeNull();
    write("src/components/New.tsx", "export const New = () => null;\n");
    expect(staleBuildReason(root, {})).toBe(stale);

    writeBuildStamp(root, {});
    fs.rmSync(path.join(root, "src/components/New.tsx"));
    expect(staleBuildReason(root, {})).toBe(stale);

    writeBuildStamp(root, {});
    fs.renameSync(path.join(root, "src/lib/grids/reorder.ts"), path.join(root, "src/lib/grids/swap.ts"));
    expect(staleBuildReason(root, {})).toBe(stale);
  });

  it("rebuilds after the schema, the build configuration or an inlined NEXT_PUBLIC_ variable changes", () => {
    const env = { NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3100", DATABASE_URL: "file:./e2e.db" };
    fakeBuild("build-1");
    writeBuildStamp(root, env);
    const stale = "source files or build settings changed since the last build";

    // Server-only variables are read at run time, not baked into the bundle
    expect(staleBuildReason(root, { ...env, DATABASE_URL: "file:./other.db" })).toBeNull();
    expect(staleBuildReason(root, { ...env, NEXT_PUBLIC_APP_URL: "http://127.0.0.1:3200" })).toBe(stale);

    write("prisma/schema.prisma", "model Grid { id String @id\n title String }\n");
    expect(staleBuildReason(root, env)).toBe(stale);

    writeBuildStamp(root, env);
    write("next.config.ts", "export default { reactStrictMode: true };\n");
    expect(staleBuildReason(root, env)).toBe(stale);
  });

  it("rebuilds when .next was replaced by another build or when the build is forced", () => {
    fakeBuild("build-1");
    writeBuildStamp(root, {});
    expect(staleBuildReason(root, {}, true)).toBe("E2E_FORCE_BUILD=1");

    fakeBuild("build-2-made-elsewhere");
    expect(staleBuildReason(root, {})).toBe("existing build was replaced since the last E2E run");
  });

  it("gives the same fingerprint for the same tree and refuses to stamp a missing build", () => {
    const first = computeBuildFingerprint(root, { NEXT_PUBLIC_APP_URL: "a" });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(computeBuildFingerprint(root, { NEXT_PUBLIC_APP_URL: "a" })).toBe(first);
    expect(() => writeBuildStamp(root, {})).toThrow(/BUILD_ID is missing/);
  });
});
