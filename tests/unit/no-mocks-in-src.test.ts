import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * AGENTS.md rule 1: fakes live only under `tests/`. `src/` has no legitimate use of the word
 * "mock" today, so the simplest rule that keeps a mock adapter, a `MOCK_*` switch or a
 * "mock" provider value from coming back is: the word does not occur there at all.
 */
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(full) : [full];
  });
}

describe("no test doubles in src/", () => {
  const root = path.join(process.cwd(), "src");
  const files = sourceFiles(root);

  it("finds the source tree", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files).toContain(path.join(root, "lib", "ai", "providers", "registry.ts"));
  });

  it("has no file whose name or text contains 'mock'", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const relative = path.relative(process.cwd(), file);
      if (/mock/i.test(relative)) offenders.push(relative);
      if (!/\.(ts|tsx|js|jsx|mjs|json|md|css)$/.test(file)) continue;
      fs.readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (/mock/i.test(line)) offenders.push(`${relative}:${index + 1}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it("does not import from tests/ anywhere in src/", () => {
    const offenders = files
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => /from\s+["'][^"']*\/tests\/|from\s+["']tests\//.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(process.cwd(), file));
    expect(offenders).toEqual([]);
  });
});
