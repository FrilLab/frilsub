import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isExtensionMessage, isRunnerRuntimeMessage } from "../lib/messaging";
import {
  createRunnerLauncher,
  isRunnerUrl,
  supportsOffscreen,
} from "../lib/runner/launcher";
import type { RunnerRuntimeMessage, SubtitleTrack } from "../types/subtitle";
import manifestConfig from "../wxt.config";

type Listener = (
  message: unknown,
  sender: { id: string },
  reply: (value: unknown) => void,
) => unknown;

const getURL = (path: string) => `chrome-extension://me/${path}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("where subtitle jobs run", () => {
  /** `alive` tells whether the page answers; opening either page starts it. */
  function stubChrome(options: {
    readonly offscreen: boolean;
    readonly version?: number;
    readonly stuckDocument?: boolean;
    readonly fails?: boolean;
  }) {
    let alive = false;
    const createDocument = vi.fn(async (_parameters: unknown) => {
      if (options.fails) throw new Error("no document");
      alive = true;
    });
    const closeDocument = vi.fn(async () => undefined);
    let onTab: () => void = () => undefined;
    const create = vi.fn(async (_parameters: unknown) => {
      alive = true;
      queueMicrotask(() => onTab());
      return { id: 5 };
    });
    vi.stubGlobal("navigator", {
      userAgent: `Mozilla/5.0 Chrome/${options.version ?? 159}.0.0.0 Safari/537.36`,
    });
    vi.stubGlobal("chrome", {
      runtime: {
        getURL,
        sendMessage: async () => {
          if (!alive) throw new Error("no receiver");
          return { ok: true, jobIds: ["job"] };
        },
        ...(options.offscreen
          ? { getContexts: async () => (options.stuckDocument ? [{}] : []) }
          : {}),
      },
      ...(options.offscreen
        ? { offscreen: { createDocument, closeDocument } }
        : {}),
      tabs: { create },
    });
    return {
      createDocument,
      closeDocument,
      create,
      whenTabOpens: (run: () => void) => {
        onTab = run;
      },
    };
  }

  it("uses one offscreen document, and no tab, where Chrome supports it", async () => {
    const chromeStub = stubChrome({ offscreen: true });
    const runner = createRunnerLauncher();
    expect(supportsOffscreen()).toBe(true);
    expect(await Promise.all([runner.ensure(), runner.ensure()])).toEqual([
      true,
      true,
    ]);
    expect(await runner.ensure()).toBe(true);
    expect(chromeStub.createDocument).toHaveBeenCalledTimes(1);
    expect(chromeStub.create).not.toHaveBeenCalled();
    expect((await runner.ping())?.jobIds).toEqual(["job"]);
  });

  it("replaces a document that does not answer", async () => {
    const chromeStub = stubChrome({ offscreen: true, stuckDocument: true });
    expect(await createRunnerLauncher().ensure()).toBe(true);
    expect(chromeStub.closeDocument).toHaveBeenCalledTimes(1);
    expect(chromeStub.createDocument).toHaveBeenCalledTimes(1);
  });

  it("reports a failure instead of opening a tab unasked", async () => {
    const chromeStub = stubChrome({ offscreen: true, fails: true });
    expect(await createRunnerLauncher().ensure()).toBe(false);
    expect(chromeStub.create).not.toHaveBeenCalled();
  });

  it("keeps the background tab for older versions", async () => {
    // Chrome 115 has the API already, but its document cannot hear a tab.
    stubChrome({ offscreen: true, version: 115 });
    expect(supportsOffscreen()).toBe(false);

    const chromeStub = stubChrome({ offscreen: false, version: 102 });
    const runner = createRunnerLauncher();
    chromeStub.whenTabOpens(() => runner.ready());
    expect(supportsOffscreen()).toBe(false);
    expect(await runner.ensure()).toBe(true);
    expect(chromeStub.create).toHaveBeenCalledWith({
      url: getURL("runner.html"),
      active: false,
    });
    expect(runner.isOwnTab(5)).toBe(true);
  });

  it("closes its own tab, unless it is the last one of the window", async () => {
    const remove = vi.fn(async () => undefined);
    let siblings: unknown[] = [{}];
    vi.stubGlobal("chrome", {
      runtime: { getURL },
      tabs: {
        // Without the `tabs` permission, Chrome 102 leaves out the address.
        get: async () => ({ windowId: 1 }),
        query: async () => siblings,
        remove,
      },
    });
    const runner = createRunnerLauncher();
    runner.setTab(5);
    await runner.closeTab();
    expect(remove).not.toHaveBeenCalled();
    siblings = [{}, {}];
    await runner.closeTab();
    expect(remove).toHaveBeenCalledWith(5);
    expect(runner.isOwnTab(5)).toBe(false);
  });

  it("trusts only its own two pages", () => {
    vi.stubGlobal("chrome", { runtime: { getURL } });
    expect(isRunnerUrl(getURL("offscreen.html"))).toBe(true);
    expect(isRunnerUrl(getURL("runner.html"))).toBe(true);
    for (const url of [
      undefined,
      getURL("popup.html"),
      "https://site.test/offscreen.html",
      `${getURL("offscreen.html")}x`,
    ]) {
      expect(isRunnerUrl(url)).toBe(false);
    }
  });

  it("requires `offscreen` and still asks for the sensitive permissions", () => {
    const manifest = manifestConfig.manifest as Record<string, unknown>;
    expect(manifest.permissions).toEqual(["storage", "activeTab", "offscreen"]);
    expect(manifest.optional_permissions).toEqual([
      "webRequest",
      "scripting",
      "tabCapture",
    ]);
    expect(manifest.minimum_chrome_version).toBe("102");
  });

  it("checks requests from the page that runs jobs", () => {
    const valid = (message: RunnerRuntimeMessage | Record<string, unknown>) =>
      isRunnerRuntimeMessage(message);
    expect(valid({ type: "RUNNER_CHECK_ACCESS", origin: "https://a.b" })).toBe(
      true,
    );
    expect(valid({ type: "RUNNER_CHECK_ACCESS" })).toBe(false);
    expect(valid({ type: "RUNNER_GET_STREAM_ID", tabId: 1, jobId: "j" })).toBe(
      true,
    );
    expect(valid({ type: "RUNNER_GET_STREAM_ID", tabId: 1 })).toBe(false);
    const listen = { type: "START_TAB_LISTENING", tabId: 1, revision: 0 };
    expect(isExtensionMessage(listen)).toBe(true);
    expect(isExtensionMessage({ ...listen, streamId: "id" })).toBe(true);
    expect(isExtensionMessage({ ...listen, streamId: 5 })).toBe(false);
    const primary = { ...listen, type: "START_TAB_PRIMARY_ACTION" };
    for (const message of [listen, primary]) {
      const asks = (allowSttModelDownload: unknown) =>
        isExtensionMessage({ ...message, allowSttModelDownload });
      expect(asks(true)).toBe(true);
      expect(asks("yes")).toBe(false);
    }
    const report = {
      type: "RUNNER_REPORT_PLAYBACK",
      tabId: 1,
      frameId: 0,
      playerId: "p",
      jobId: "j",
      active: true,
    };
    expect(valid(report)).toBe(true);
    expect(valid({ ...report, frameId: -1 })).toBe(false);
  });
});

describe("the engine with only Chrome's `runtime`", () => {
  let listener: Listener;
  let sent: RunnerRuntimeMessage[];
  let ports: { disconnect: ReturnType<typeof vi.fn> }[];

  const ask = (message: unknown) =>
    new Promise((resolve) => {
      listener(message, { id: "me" }, resolve);
    });
  const updates = () =>
    sent.filter((message) => message.type === "RUNNER_JOB_UPDATE");

  beforeEach(() => {
    sent = [];
    ports = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("addEventListener", () => undefined);
    vi.stubGlobal("chrome", {
      runtime: {
        id: "me",
        getURL,
        onMessage: {
          addListener: (next: Listener) => {
            listener = next;
          },
        },
        connect: () => {
          const port = {
            disconnect: vi.fn(),
            onDisconnect: { addListener: () => undefined },
          };
          ports.push(port);
          return port;
        },
        sendMessage: async (message: RunnerRuntimeMessage) => {
          sent.push(message);
          return { ok: true };
        },
      },
    });
  });
  afterEach(() => vi.useRealTimers());

  async function start() {
    const close = vi.fn();
    const { startRunner } = await import("../lib/runner/engine");
    startRunner({ close, getTabStreamId: async () => "stream" });
    return { close };
  }

  const track = {
    id: "t",
    origin: "detected",
    format: "vtt",
    language: "en",
    timing: "timed",
    plainText: "Hello",
    diagnostics: [],
    cues: [{ id: "c", index: 0, startMs: 0, endMs: 1_000, text: "Hello" }],
  } as unknown as SubtitleTrack;

  it("translates, reports keys instead of text, and closes when idle", async () => {
    vi.stubGlobal("Translator", {
      availability: async () => "available",
      create: async () => ({
        translate: async (text: string) => `ko:${text}`,
        destroy: () => undefined,
      }),
    });
    const { close } = await start();
    await ask({
      type: "RUNNER_START_TRANSLATION",
      tabId: 1,
      tabRevision: 0,
      jobId: "job",
      playerId: null,
      sourceTrack: track,
      sourceLanguage: "en",
      detectedSourceLanguage: "en",
      targetLanguage: "ko",
      allowTranslationDownload: false,
    });
    expect(await ask({ type: "RUNNER_PING" })).toMatchObject({
      jobIds: ["job"],
    });
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(50);
      expect(updates().at(-1)).toMatchObject({ status: "completed" });
    });
    expect(updates()[0]).toMatchObject({
      status: "translating",
      progress: { key: "translatingSubtitles" },
    });
    expect(updates().at(-1)).toMatchObject({
      translatedTrack: { plainText: "ko:Hello" },
    });
    // The connection that stands for running work is given up with it.
    expect(ports).toHaveLength(1);
    expect(ports[0]?.disconnect).toHaveBeenCalled();

    // A question means that a job is on its way.
    await vi.advanceTimersByTimeAsync(2_000);
    await ask({ type: "RUNNER_PING" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps an ended job as its own until the last report has arrived", async () => {
    vi.stubGlobal("Translator", {
      availability: async () => "available",
      create: async () => ({
        translate: async (text: string) => `ko:${text}`,
        destroy: () => undefined,
      }),
    });
    let arrive: () => void = () => undefined;
    const send = chrome.runtime.sendMessage as unknown as (
      message: RunnerRuntimeMessage,
    ) => Promise<unknown>;
    vi.stubGlobal("chrome", {
      runtime: {
        ...chrome.runtime,
        sendMessage: async (message: RunnerRuntimeMessage) => {
          await send(message);
          if (
            message.type === "RUNNER_JOB_UPDATE" &&
            message.status === "completed"
          ) {
            await new Promise<void>((resolve) => {
              arrive = resolve;
            });
          }
          return { ok: true };
        },
      },
    });
    const { close } = await start();
    await ask({
      type: "RUNNER_START_TRANSLATION",
      tabId: 1,
      tabRevision: 0,
      jobId: "job",
      playerId: null,
      sourceTrack: track,
      sourceLanguage: "en",
      detectedSourceLanguage: "en",
      targetLanguage: "ko",
      allowTranslationDownload: false,
    });
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(50);
      expect(updates().at(-1)).toMatchObject({ status: "completed" });
    });
    // The service worker would call a job lost that nobody claims.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await ask({ type: "RUNNER_PING" })).toMatchObject({
      jobIds: ["job"],
    });
    expect(ports[0]?.disconnect).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    arrive();
    await vi.advanceTimersByTimeAsync(0);
    expect(await ask({ type: "RUNNER_PING" })).toMatchObject({ jobIds: [] });
    expect(ports[0]?.disconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("waits for a click elsewhere before a translation model is downloaded", async () => {
    const create = vi.fn();
    vi.stubGlobal("Translator", {
      availability: async () => "downloadable",
      create,
    });
    await start();
    await ask({
      type: "RUNNER_START_TRANSLATION",
      tabId: 1,
      tabRevision: 0,
      jobId: "job",
      playerId: null,
      sourceTrack: track,
      sourceLanguage: "en",
      detectedSourceLanguage: "en",
      targetLanguage: "ko",
      // Consent alone is not enough: there is no click in this document.
      allowTranslationDownload: true,
    });
    await vi.waitFor(() =>
      expect(updates().at(-1)).toMatchObject({
        status: "needs_translation_consent",
      }),
    );
    expect(create).not.toHaveBeenCalled();

    // The click in the panel reaches this document only while it is fresh.
    const confirm = () =>
      ask({
        type: "RUNNER_CONFIRM_TRANSLATION_CONSENT",
        tabId: 1,
        jobId: "job",
      });
    expect(await confirm()).toEqual({ ok: false });
    expect(create).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { userActivation: { isActive: true } });
    expect(
      await ask({
        type: "RUNNER_CONFIRM_TRANSLATION_CONSENT",
        tabId: 1,
        jobId: "another",
      }),
    ).toEqual({ ok: false });
    expect(await confirm()).toEqual({ ok: true });
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });
});
