import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A page rendered on the server cannot call a plain function that lives in a "use client" file: Next hands it a
// reference, not the function, and the page fails when it is opened. Neither the type check, the build nor a unit
// test of the function notices, so the imports are checked here. Components (capital letter) and types are fine.
const root = process.cwd();
const isClient = (path: string) => /^\s*["']use client["']/.test(readFileSync(path, "utf8"));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("server files and client modules", () => {
  it("no server file imports a plain function from a client component file", () => {
    const wrong: string[] = [];
    for (const path of ["app", "lib", "components"].flatMap((d) => files(join(root, d)))) {
      if (isClient(path)) continue;
      for (const m of readFileSync(path, "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*"@\/([^"]+)"/g)) {
        const target = [".tsx", ".ts", "/index.ts"].map((e) => join(root, m[2] + e)).find((p) => existsSync(p));
        if (!target || !isClient(target)) continue;
        for (const name of m[1].split(",").map((n) => n.trim())) if (/^[a-z]/.test(name) && !name.startsWith("type ")) wrong.push(`${path.slice(root.length + 1)}: ${name} from ${m[2]}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
