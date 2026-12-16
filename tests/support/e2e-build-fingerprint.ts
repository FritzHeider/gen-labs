import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Decides whether the E2E harness may serve the `.next` bundle that is already on disk.
 *
 * `next start` serves whatever was last built, so the harness records a fingerprint of everything
 * that goes into the bundle next to it and rebuilds whenever the working tree no longer matches.
 */

/** Directories whose every file is compiled into, or decides the shape of, the production bundle. */
export const BUILD_INPUT_DIRS = ["src"] as const;

/** Single files that change what `next build` produces. */
export const BUILD_INPUT_FILES = [
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json",
  "postcss.config.mjs",
  "prisma/schema.prisma",
] as const;

/** Where the fingerprint of the last harness build is kept, inside the build output itself. */
export const BUILD_STAMP_FILE = "e2e-build-stamp.json";

/** Environment the build runs with; only its `NEXT_PUBLIC_*` entries are read. */
export type BuildEnv = Readonly<Record<string, string | undefined>>;

export interface BuildStamp {
  /** Hash of the build inputs the bundle was made from. */
  fingerprint: string;
  /** `.next/BUILD_ID` of that bundle, so a build made by anything else is never mistaken for it. */
  buildId: string;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Hash of every build input under `rootDir` plus the `NEXT_PUBLIC_*` variables, which Next.js
 * inlines into the client bundle at build time. File paths are part of the hash, so adding,
 * removing or renaming a file changes it as well as editing one.
 */
export function computeBuildFingerprint(rootDir: string, env: BuildEnv = process.env): string {
  const files: string[] = [];
  for (const dir of BUILD_INPUT_DIRS) {
    const full = path.join(rootDir, dir);
    if (fs.existsSync(full)) files.push(...listFiles(full));
  }
  for (const file of BUILD_INPUT_FILES) {
    const full = path.join(rootDir, file);
    if (fs.existsSync(full)) files.push(full);
  }

  const hash = createHash("sha256");
  const relative = files.map((file) => path.relative(rootDir, file).split(path.sep).join("/")).sort();
  for (const rel of relative) {
    const content = fs.readFileSync(path.join(rootDir, rel));
    hash.update(`file:${rel}:${createHash("sha256").update(content).digest("hex")}\n`);
  }

  const publicEnv = Object.keys(env)
    .filter((name) => name.startsWith("NEXT_PUBLIC_"))
    .sort();
  for (const name of publicEnv) {
    hash.update(`env:${name}=${env[name] ?? ""}\n`);
  }

  return hash.digest("hex");
}

function readBuildId(rootDir: string): string | null {
  try {
    const buildId = fs.readFileSync(path.join(rootDir, ".next", "BUILD_ID"), "utf8").trim();
    return buildId.length > 0 ? buildId : null;
  } catch {
    return null;
  }
}

function readBuildStamp(rootDir: string): BuildStamp | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(rootDir, ".next", BUILD_STAMP_FILE), "utf8"));
    if (parsed && typeof parsed === "object") {
      const stamp = parsed as Record<string, unknown>;
      if (typeof stamp.fingerprint === "string" && typeof stamp.buildId === "string") {
        return { fingerprint: stamp.fingerprint, buildId: stamp.buildId };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Why the bundle under `rootDir/.next` must be rebuilt before it is served, or `null` when it was
 * built by the harness from exactly the build inputs that are on disk now.
 */
export function staleBuildReason(
  rootDir: string,
  env: BuildEnv = process.env,
  forceBuild = false
): string | null {
  if (forceBuild) return "E2E_FORCE_BUILD=1";
  const buildId = readBuildId(rootDir);
  if (!buildId) return "no production build found";
  const stamp = readBuildStamp(rootDir);
  if (!stamp) return "existing build was not made by the E2E harness";
  if (stamp.buildId !== buildId) return "existing build was replaced since the last E2E run";
  if (stamp.fingerprint !== computeBuildFingerprint(rootDir, env)) {
    return "source files or build settings changed since the last build";
  }
  return null;
}

/** Records that the bundle now in `rootDir/.next` was built from the current build inputs. */
export function writeBuildStamp(rootDir: string, env: BuildEnv = process.env): BuildStamp {
  const buildId = readBuildId(rootDir);
  if (!buildId) {
    throw new Error("Cannot stamp the E2E build: .next/BUILD_ID is missing after the build");
  }
  const stamp: BuildStamp = { fingerprint: computeBuildFingerprint(rootDir, env), buildId };
  fs.writeFileSync(path.join(rootDir, ".next", BUILD_STAMP_FILE), `${JSON.stringify(stamp, null, 2)}\n`);
  return stamp;
}
