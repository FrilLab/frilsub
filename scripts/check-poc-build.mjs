#!/usr/bin/env node
// Check the actual unpacked build, not just the build flag values.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const mode = process.argv[2];
assert.ok(
  ["both", "ai", "stt", "none"].includes(mode),
  "Usage: node scripts/check-poc-build.mjs both|ai|stt|none",
);
const root = ".output/chrome-mv3";
const chunks = join(root, "chunks");
const popup = readdirSync(chunks).find((name) => /^popup-.*\.js$/.test(name));
assert.ok(popup, "Missing popup bundle");
const source = readFileSync(join(chunks, popup), "utf8");
for (const feature of ["ai", "stt"]) {
  const page = `${feature}-poc.html`;
  const expected = mode === "both" || mode === feature;
  assert.equal(existsSync(join(root, page)), expected, `${page} inclusion`);
  assert.equal(source.includes(page), expected, `${page} popup link`);
}
const assets = readdirSync(join(root, "assets"));
const includeStt = mode === "both" || mode === "stt";
for (const fixture of [
  /^en-short-.*\.wav$/,
  /^en-short-.*\.mp3$/,
  /^ko-short-.*\.mp3$/,
  /^ja-short-.*\.mp3$/,
]) {
  assert.equal(assets.some((name) => fixture.test(name)), includeStt, `Speech fixture ${fixture} inclusion`);
}
console.log(`PoC page/link and speech fixture inclusion verified: ${mode}`);
