import { readdirSync, readFileSync } from "node:fs";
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

  it("lists packages that other dependencies pull into the build", () => {
    const notices = readFileSync("public/THIRD_PARTY_NOTICES.txt", "utf8");
    // Found from a source-map build of the extension; update both together.
    const bundled = [
      "scheduler",
      "onnxruntime-common",
      "@radix-ui/react-compose-refs",
      "@radix-ui/utils",
      "@wxt-dev/browser",
      "tailwindcss",
      "wxt",
    ];
    const installed = readdirSync("node_modules/.pnpm");
    for (const name of bundled) {
      const prefix = `${name.replace("/", "+")}@`;
      const versions = installed
        .filter((dir) => dir.startsWith(prefix))
        .map((dir) => dir.slice(prefix.length).split("_")[0]);
      expect(
        versions.some((version) => notices.includes(`${name} ${version} (`)),
      ).toBe(true);
    }
  });

  it("credits code adapted from FrilLens Plus", () => {
    const notices = readFileSync("public/THIRD_PARTY_NOTICES.txt", "utf8");
    const source = readFileSync("lib/audio/media-payload.ts", "utf8");
    const commit = /[0-9a-f]{40,}/.exec(source)?.[0] ?? "missing";
    expect(notices).toContain(commit);
    expect(notices).toContain("Copyright (c) 2026 mors119\n\nPermission is");
  });

  it("says where to get the exact MPL-2.0 source of mediabunny", () => {
    const notices = readFileSync("public/THIRD_PARTY_NOTICES.txt", "utf8");
    const { version } = JSON.parse(
      readFileSync("node_modules/mediabunny/package.json", "utf8"),
    ) as { version: string };
    expect(notices).toContain(
      `https://github.com/Vanilagy/mediabunny/tree/v${version}`,
    );
    expect(notices).toContain(`mediabunny-${version}.tgz`);
    expect(notices).toContain("Mozilla Public License Version 2.0");
  });
});
