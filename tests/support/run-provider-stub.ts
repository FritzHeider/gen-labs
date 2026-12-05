import { startProviderStub } from "./provider-stub-server";

/**
 * Runs the provider stub as its own process, for checks against `next build && next start`:
 *
 *   npx vite-node tests/support/run-provider-stub.ts -- --port 4010
 *
 * It prints the environment variables that point the app at it. Control endpoints:
 *   GET  /__stub/requests   requests received so far
 *   POST /__stub/fail       { provider, bodyIncludes?, status?, times? | "all" }
 *   POST /__stub/delay      { provider, ms, times? }   hold upcoming requests before answering
 *   POST /__stub/set        { inpaintIgnoresMask, depthAsColour, cutoutOpaque, videoNotVideo,
 *                             videoQueueError, videoQueueHoldMs }   change how the models behave
 *   POST /__stub/reset      forget requests, failure and delay rules
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const portFlag = args.indexOf("--port");
  const port = portFlag >= 0 ? Number(args[portFlag + 1]) : 4010;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--port must be a TCP port number, got "${args[portFlag + 1]}"`);
  }

  const stub = await startProviderStub({ port });
  console.log(`provider stub listening on ${stub.url}`);
  for (const [name, value] of Object.entries(stub.env())) {
    console.log(`${name}=${value}`);
  }

  const stop = () => {
    stub.close().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
