import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

function collectSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? collectSourceFiles(full) : [full];
  });
}

function parseEnvExampleKeys(content: string): Set<string> {
  const keys = new Set<string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Match active `KEY=...` or commented `# KEY=...` documentation entries
    const match = line.match(/^(?:#\s*)?([A-Z][A-Z0-9_]*)\s*=/);
    if (match) {
      keys.add(match[1]);
    }
  }
  return keys;
}

describe(".env.example parity with runtime configuration", () => {
  const root = process.cwd();
  const envExamplePath = path.join(root, ".env.example");
  const envExampleContent = fs.readFileSync(envExamplePath, "utf8");
  const documentedKeys = parseEnvExampleKeys(envExampleContent);

  it("documents every static process.env variable referenced in src/ and prisma/schema.prisma", () => {
    const srcFiles = collectSourceFiles(path.join(root, "src")).filter((file) =>
      /\.(ts|tsx|js|jsx|mjs)$/.test(file)
    );
    const referenced = new Set<string>();

    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      const matches = content.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)\b/g);
      for (const match of matches) {
        const key = match[1];
        if (key === "NODE_ENV") continue;
        referenced.add(key);
      }
    }

    const schemaContent = fs.readFileSync(path.join(root, "prisma", "schema.prisma"), "utf8");
    for (const match of schemaContent.matchAll(/env\("([A-Z][A-Z0-9_]*)"\)/g)) {
      referenced.add(match[1]);
    }

    const missing = [...referenced].filter((key) => !documentedKeys.has(key)).sort();
    expect(missing).toEqual([]);
  });

  it("documents dynamic provider gateway URLs and timeout override variables", () => {
    const dynamicVars = [
      "GEMINI_BASE_URL",
      "OPENAI_BASE_URL",
      "ANTHROPIC_BASE_URL",
      "FAL_BASE_URL",
      "FAL_QUEUE_BASE_URL",
      "REPLICATE_BASE_URL",
      "LLM_TIMEOUT_MS",
      "AI_PROVIDER_TIMEOUT_MS",
      "AI_PROVIDER_TIMEOUT_MS_TILE_IMAGE",
      "AI_PROVIDER_TIMEOUT_MS_TILE_INPAINT",
      "AI_PROVIDER_TIMEOUT_MS_DEPTH_MAP",
      "AI_PROVIDER_TIMEOUT_MS_REMOVE_BG",
      "AI_PROVIDER_TIMEOUT_MS_UPSCALE_4K",
      "AI_PROVIDER_TIMEOUT_MS_FOLEY_AUDIO",
      "AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN",
    ];
    const missing = dynamicVars.filter((key) => !documentedKeys.has(key));
    expect(missing).toEqual([]);
  });

  it("does not retain stale AWS_* S3 variable names", () => {
    const staleVars = ["AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_S3_BUCKET"];
    const present = staleVars.filter((key) => documentedKeys.has(key));
    expect(present).toEqual([]);
  });

  it("documents the actual 600000ms video_gen provider timeout default", () => {
    expect(envExampleContent).toContain("video_gen 600000");
    expect(envExampleContent).toContain('AI_PROVIDER_TIMEOUT_MS_VIDEO_GEN="600000"');
    expect(envExampleContent).not.toContain("video_gen 300000");
  });
});
