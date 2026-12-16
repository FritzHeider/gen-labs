import { ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { staleBuildReason, writeBuildStamp } from "./e2e-build-fingerprint";
import { startProviderStub } from "./provider-stub-server";

const E2E_DB_URL = "file:./e2e.db";
const E2E_DB_FILES = [
  "prisma/e2e.db",
  "prisma/e2e.db-journal",
  "prisma/e2e.db-wal",
  "prisma/e2e.db-shm",
];

function removeE2eDbFiles(): void {
  for (const rel of E2E_DB_FILES) {
    fs.rmSync(path.join(process.cwd(), rel), { force: true });
  }
}

function runSyncCommand(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env,
    cwd: process.cwd(),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

async function main(): Promise<void> {
  const stubPort = Number(process.env.E2E_STUB_PORT || 4019);
  const appPort = Number(process.env.E2E_APP_PORT || 3100);
  const appUrl = process.env.E2E_BASE_URL || `http://127.0.0.1:${appPort}`;

  const stub = await startProviderStub({ port: stubPort });
  console.log(`[e2e] provider stub listening on ${stub.url}`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...stub.env(),
    // The stub does not serve Gemini: never let a key from the shell reach the real service
    GEMINI_API_KEY: "",
    NODE_ENV: "production",
    DATABASE_URL: E2E_DB_URL,
    STORAGE_DRIVER: "local",
    NEXT_PUBLIC_APP_URL: appUrl,
  };

  removeE2eDbFiles();
  runSyncCommand("npx", ["prisma", "db", "push", "--skip-generate"], env);

  // `next start` serves the bundle on disk, so rebuild unless it was made from the current sources.
  const rebuildReason = staleBuildReason(process.cwd(), env, process.env.E2E_FORCE_BUILD === "1");
  if (rebuildReason) {
    console.log(`[e2e] building Next.js production bundle (${rebuildReason})...`);
    runSyncCommand("npm", ["run", "build"], env);
    writeBuildStamp(process.cwd(), env);
  } else {
    console.log("[e2e] reusing the Next.js production bundle: it matches the working tree");
  }

  let appProc: ChildProcess | null = null;
  let shuttingDown = false;

  const cleanup = async (exitCode: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (appProc && appProc.exitCode === null) {
      appProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (appProc && appProc.exitCode === null) appProc.kill("SIGKILL");
          resolve();
        }, 5000);
        appProc?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await stub.close().catch(() => {});
    removeE2eDbFiles();
    process.exit(exitCode);
  };

  process.on("SIGINT", () => {
    void cleanup(0);
  });
  process.on("SIGTERM", () => {
    void cleanup(0);
  });

  appProc = spawn("npx", ["next", "start", "-p", String(appPort), "-H", "127.0.0.1"], {
    stdio: "inherit",
    env,
    cwd: process.cwd(),
  });

  appProc.on("exit", (code) => {
    if (!shuttingDown) {
      void cleanup(code ?? 1);
    }
  });
}

main().catch((err: unknown) => {
  console.error("[e2e] server runner failed:", err);
  process.exit(1);
});
