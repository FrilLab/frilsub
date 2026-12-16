#!/usr/bin/env node
/**
 * Reproducible real-Chrome benchmark and capability probe runner for FrilSub #70.
 *
 * Launches Google Chrome in a clean temporary profile, loads the unpacked
 * `pnpm build:stt-poc` extension via CDP, verifies popup isolation, runs passive
 * capability probes, benchmarks offline batch audio decoding/segmentation across
 * synthetic WAV/MP3 fixtures (short, edge-case, and optional 60s/180s), verifies
 * explicit Prompt API audio session setup, and checks offline zero-network operation.
 *
 * Zero extra npm dependencies (uses Node 22+ built-in `fetch` and `WebSocket`).
 *
 * Usage:
 *   pnpm build:stt-poc
 *   node scripts/run-stt-poc-chrome.mjs
 *   node scripts/run-stt-poc-chrome.mjs --include-long --with-experimental-flags
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const EXT_DIR = join(REPO_ROOT, ".output", "chrome-mv3");
const FIXTURE_DIR = join(REPO_ROOT, "tests", "fixtures", "stt");

function findChromeBinary() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Google Chrome binary not found. Set CHROME_PATH=/path/to/chrome.",
  );
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function withChrome(userDataDir, extraFlags, fn) {
  const chrome = findChromeBinary();
  const port = 9400 + Math.floor(Math.random() * 400);
  const proc = spawn(
    chrome,
    [
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${port}`,
      "--enable-unsafe-extension-debugging",
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1100,820",
      ...extraFlags,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  try {
    let version = null;
    for (let i = 0; i < 60; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`);
        if (res.ok) {
          version = await res.json();
          break;
        }
      } catch {}
      await sleep(250);
    }
    if (!version) throw new Error("Chrome failed to open CDP endpoint");

    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener("open", res);
      ws.addEventListener("error", rej);
    });

    let nextId = 1;
    const pending = new Map();
    const listeners = new Set();

    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(JSON.stringify(msg.error)));
        else p.res(msg.result);
      } else {
        for (const l of listeners) l(msg);
      }
    });

    const send = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          }),
        );
      });

    const onEvent = (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    };

    const out = await fn({ send, onEvent, version });
    ws.close();
    return out;
  } finally {
    proc.kill("SIGTERM");
    await sleep(600);
    try {
      proc.kill("SIGKILL");
    } catch {}
  }
}

async function evalJson(send, sessionId, expression, userGesture = false) {
  const res = await send(
    "Runtime.evaluate",
    {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture,
    },
    sessionId,
  );
  if (res.exceptionDetails) {
    throw new Error(
      `Eval error: ${res.exceptionDetails.text ?? JSON.stringify(res.exceptionDetails)}`,
    );
  }
  return res.result?.value;
}

async function readReport(send, sessionId) {
  const raw = await evalJson(
    send,
    sessionId,
    `document.querySelector('[data-testid="sanitized-report"]')?.textContent || "null"`,
  );
  return JSON.parse(raw);
}

async function clickButtonByText(send, sessionId, label) {
  const clicked = await evalJson(
    send,
    sessionId,
    `(() => {
      const btn = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === ${JSON.stringify(label)});
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    })()`,
    true,
  );
  if (!clicked) throw new Error(`Button not found or disabled: ${label}`);
}

async function runProbeAndWait(send, sessionId) {
  await clickButtonByText(send, sessionId, "Run capability probe");
  for (let i = 0; i < 60; i += 1) {
    await sleep(150);
    const rep = await readReport(send, sessionId);
    if (rep?.probe) return rep;
  }
  throw new Error("Timed out waiting for capability probe");
}

async function runDecodeFixture(send, sessionId, filePath) {
  const { root } = await send("DOM.getDocument", { depth: -1 }, sessionId);
  const { nodeId } = await send(
    "DOM.querySelector",
    { nodeId: root.nodeId, selector: 'input[type="file"]' },
    sessionId,
  );
  if (!nodeId) throw new Error("File input not found on stt-poc.html");

  const previousRun = (await readReport(send, sessionId))?.decodeRunId ?? 0;
  // Reset input value so re-selecting the same filename still fires onChange.
  await evalJson(
    send,
    sessionId,
    `(() => { const el = document.querySelector('input[type="file"]'); if (el) el.value = ""; })()`,
  );
  await send("DOM.setFileInputFiles", { nodeId, files: [filePath] }, sessionId);

  for (let i = 0; i < 100; i += 1) {
    await sleep(150);
    const report = await readReport(send, sessionId);
    const busy = await evalJson(
      send,
      sessionId,
      `Boolean(document.querySelector('input[type="file"]')?.disabled)`,
    );
    if (!busy && report?.decodeRunId > previousRun) {
      if (report.decodeStage === "failure") {
        throw new Error(`Fixture decode failed at stage: ${report.decodeFailedStage}`);
      }
      if (report.decodeStage === "ready" && report.audio) {
        const canPreview = await evalJson(
          send,
          sessionId,
          'Boolean(document.querySelector("audio")?.getAttribute("src")?.startsWith("blob:"))',
        );
        if (!canPreview) throw new Error("Decoded WAV preview was not created");
        return report.audio;
      }
    }
  }
  throw new Error(`Timed out decoding fixture: ${filePath}`);
}

async function main() {
  if (!existsSync(join(EXT_DIR, "stt-poc.html"))) {
    console.error(
      "Missing .output/chrome-mv3/stt-poc.html. Run `pnpm build:stt-poc` first.",
    );
    process.exit(1);
  }

  const includeLong = process.argv.includes("--include-long");
  const withExperimentalFlags = process.argv.includes(
    "--with-experimental-flags",
  );

  const longDir = includeLong
    ? mkdtempSync(join(tmpdir(), "frilsub-stt-long-"))
    : null;
  if (longDir) {
    execFileSync(
      "node",
      [
        join(REPO_ROOT, "scripts", "generate-stt-fixtures.mjs"),
        "--long-only",
        "--long-dir",
        longDir,
      ],
      { stdio: "inherit" },
    );
  }

  const userDataDir = mkdtempSync(join(tmpdir(), "frilsub-70-bench-"));
  const manifestData = JSON.parse(
    readFileSync(join(FIXTURE_DIR, "manifest.json"), "utf8"),
  );

  try {
    const defaultRun = await withChrome(
      userDataDir,
      [],
      async ({ send, onEvent, version }) => {
        const { id: extId } = await send("Extensions.loadUnpacked", {
          path: EXT_DIR,
        });

        // 1. Verify popup isolation (zero console errors, OFF by default)
        const { targetId: popupTarget } = await send("Target.createTarget", {
          url: `chrome-extension://${extId}/popup.html`,
        });
        const { sessionId: popupSess } = await send("Target.attachToTarget", {
          targetId: popupTarget,
          flatten: true,
        });
        await send("Runtime.enable", {}, popupSess);
        const popupErrors = [];
        const offPopup = onEvent((msg) => {
          if (
            msg.sessionId === popupSess &&
            msg.method === "Runtime.exceptionThrown"
          ) {
            popupErrors.push(msg.params?.exceptionDetails?.text ?? "exception");
          }
        });
        await sleep(800);
        const popupCheck = await evalJson(
          send,
          popupSess,
          `({
            switchChecked: document.querySelector('[role="switch"]')?.getAttribute("aria-checked") ?? null,
            hasTextarea: Boolean(document.querySelector("textarea")),
          })`,
        );
        offPopup();

        // 2. Open stt-poc.html and run passive capability probe
        const { targetId: pocTarget } = await send("Target.createTarget", {
          url: `chrome-extension://${extId}/stt-poc.html`,
        });
        const { sessionId: pocSess } = await send("Target.attachToTarget", {
          targetId: pocTarget,
          flatten: true,
        });
        await send("DOM.enable", {}, pocSess);
        await send("Network.enable", {}, pocSess);
        await sleep(800);

        const initialReport = await runProbeAndWait(send, pocSess);

        // 3. Benchmark offline batch decode + segmentation across all fixtures
        const decodeBenchmarks = [];
        const filesToRun = [];
        for (const fixture of manifestData.fixtures) {
          for (const file of fixture.files) {
            filesToRun.push({
              fixtureId: fixture.id,
              format: file.format,
              path: join(FIXTURE_DIR, file.path),
            });
          }
        }
        if (longDir) {
          for (const sec of [60, 180]) {
            filesToRun.push({
              fixtureId: `en-long-${sec}s`,
              format: "wav",
              path: join(longDir, `en-long-${sec}s.wav`),
            });
            filesToRun.push({
              fixtureId: `en-long-${sec}s`,
              format: "mp3",
              path: join(longDir, `en-long-${sec}s.mp3`),
            });
          }
        }

        for (const item of filesToRun) {
          const audio = await runDecodeFixture(send, pocSess, item.path);
          decodeBenchmarks.push({
            fixtureId: item.fixtureId,
            format: item.format,
            ...audio,
          });
        }

        // 4. Test explicit user-initiated Prompt API audio setup (EN/KO/JA)
        const prepareResults = {};
        for (const lang of ["en", "ko", "ja"]) {
          await evalJson(
            send,
            pocSess,
            `(() => {
              const sel = document.querySelector("#stt-language");
              sel.value = ${JSON.stringify(lang)};
              sel.dispatchEvent(new Event("change", { bubbles: true }));
            })()`,
          );
          await sleep(100);
          const selected = await readReport(send, pocSess);
          if (selected.transcription.language !== lang) {
            throw new Error(`STT language selection failed: ${lang}`);
          }
          await clickButtonByText(
            send,
            pocSess,
            "Prepare Prompt API Audio Session",
          );
          let rep;
          for (let i = 0; i < 200; i += 1) {
            await sleep(150);
            rep = await readReport(send, pocSess);
            const busy = await evalJson(
              send,
              pocSess,
              'Boolean([...document.querySelectorAll("button")].find(b => b.textContent.trim() === "Prepare Prompt API Audio Session")?.disabled)',
            );
            if (!busy) break;
          }
          if (!rep || rep.transcription.sessionState === "downloading") {
            throw new Error(`Timed out preparing STT session: ${lang}`);
          }
          prepareResults[lang] = rep.transcription.sessionState;
        }

        // Direct raw LanguageModel.create({ expectedInputs: [{ type: "audio" }] }) error check
        const rawCreateAudioError = await evalJson(
          send,
          pocSess,
          `(async () => {
            if (typeof LanguageModel === "undefined") return "api_unsupported";
            try {
              const s = await LanguageModel.create({
                expectedInputs: [{ type: "text", languages: ["en"] }, { type: "audio" }],
                expectedOutputs: [{ type: "text", languages: ["en"] }],
              });
              s.destroy();
              return "created_ok";
            } catch (e) {
              return (e?.name || "Error") + ": " + (e?.message || String(e));
            }
          })()`,
          true,
        );

        // 5. Offline decode check with CDP network offline emulation + request count
        const offlineRequests = [];
        const offNet = onEvent((msg) => {
          if (
            msg.sessionId === pocSess &&
            msg.method === "Network.requestWillBeSent"
          ) {
            const url = msg.params?.request?.url ?? "";
            if (!url.startsWith("chrome-extension://")) {
              offlineRequests.push(url);
            }
          }
        });
        await send(
          "Network.emulateNetworkConditions",
          { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
          pocSess,
        );
        await sleep(300);
        const offlineDecode = await runDecodeFixture(
          send,
          pocSess,
          join(FIXTURE_DIR, "en-edge-cases.mp3"),
        );
        const offlineOnLineFlag = await evalJson(
          send,
          pocSess,
          "navigator.onLine",
        );
        offNet();

        return {
          browser: version.Browser,
          popupIsolation: { ...popupCheck, consoleErrors: popupErrors },
          probe: initialReport.probe,
          decodeBenchmarks,
          preparePromptAudioByLang: prepareResults,
          rawCreateAudioError,
          offlineDecodeVerification: {
            navigatorOnLine: offlineOnLineFlag,
            externalNetworkRequests: offlineRequests.length,
            fixture: offlineDecode.label,
            durationMs: offlineDecode.durationMs,
            decodeAndChunkTotalMs: offlineDecode.decodeAndChunkTotalMs,
            chunkCount: offlineDecode.chunkCount,
          },
        };
      },
    );

    let experimentalFlagsRun = null;
    if (withExperimentalFlags) {
      // Enable #prompt-api (Multilingual), #prompt-api-multimodal-input, #gemma4-for-built-in-ai
      await withChrome(userDataDir, [], async ({ send }) => {
        const { targetId } = await send("Target.createTarget", {
          url: "chrome://flags/",
        });
        const { sessionId } = await send("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        await sleep(1200);
        await evalJson(
          send,
          sessionId,
          `(() => {
            const root = document.querySelector("flags-app")?.shadowRoot;
            const set = (id, idx) => {
              const sel = root?.getElementById(id)?.shadowRoot?.querySelector("select");
              if (sel) { sel.selectedIndex = idx; sel.dispatchEvent(new Event("change", { bubbles: true })); }
            };
            set("prompt-api", 2);
            set("prompt-api-multimodal-input", 1);
            set("gemma4-for-built-in-ai", 1);
          })()`,
          true,
        );
        await sleep(600);
      });

      experimentalFlagsRun = await withChrome(
        userDataDir,
        [
          "--enable-features=OptimizationGuideOnDeviceModel:BypassPerfRequirement/true",
        ],
        async ({ send }) => {
          const { id: extId } = await send("Extensions.loadUnpacked", {
            path: EXT_DIR,
          });
          const { targetId } = await send("Target.createTarget", {
            url: `chrome-extension://${extId}/stt-poc.html`,
          });
          const { sessionId } = await send("Target.attachToTarget", {
            targetId,
            flatten: true,
          });
          await sleep(1000);
          const rep = await runProbeAndWait(send, sessionId);
          return {
            flags: [
              "prompt-api=Enabled Multilingual",
              "prompt-api-multimodal-input=Enabled",
              "gemma4-for-built-in-ai=Enabled",
              "OptimizationGuideOnDeviceModel:BypassPerfRequirement/true",
            ],
            promptApiMatrix: rep.probe.promptApiMatrix,
          };
        },
      );
    }

    const finalOutput = {
      schemaVersion: 1,
      runAtIso: new Date().toISOString(),
      defaultChromeStable: defaultRun,
      experimentalFlagsComparison: experimentalFlagsRun,
    };

    console.log(JSON.stringify(finalOutput, null, 2));
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
    if (longDir) rmSync(longDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
