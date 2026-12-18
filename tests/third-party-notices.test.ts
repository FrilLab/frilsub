import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const BUILD_ONLY = new Set(["tailwindcss", "wxt"]);

describe("bundled licence notices", () => {
  it("lists the installed version of every bundled dependency", () => {
    const notices = readFileSync("public/THIRD_PARTY_NOTICES.txt", "utf8");
    const { dependencies } = JSON.parse(
      readFileSync("package.json", "utf8"),
    ) as { dependencies: Record<string, string> };
    for (const name of Object.keys(dependencies)) {
      if (BUILD_ONLY.has(name)) continue;
      const { version } = JSON.parse(
        readFileSync(`node_modules/${name}/package.json`, "utf8"),
      ) as { version: string };
      expect(notices).toContain(`- ${name} ${version} (`);
    }
  });
});
