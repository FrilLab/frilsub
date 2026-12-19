import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createWhisperLocalSttEngine,
  recognitionThreads,
  type WhisperWorkerAdapter,
} from "../lib/stt/whisper-engine";
import {
  cacheKeyForArtifact,
  downloadWhisperModel,
  type ModelDownloadProgress,
  type PinnedModelArtifact,
  sha256Hex,
  WHISPER_BASE_Q8_ARTIFACTS,
  WHISPER_BASE_Q8_CACHE_NAME,
  WHISPER_BASE_Q8_REMOTE_BASE,
} from "../lib/stt/whisper-model";
import type { WhisperWorkerRequest } from "../lib/stt/whisper-worker";

function memoryCaches() {
  let store = new Map<string, Response>();
  const cacheStorage = {
    async open() {
      const opened = store;
      return {
        match: async (key: string) => opened.get(key)?.clone(),
        put: async (key: string, res: Response) => {
          opened.set(key, res);
        },
        delete: async (key: string) => opened.delete(key),
      };
    },
    has: async () => true,
    async delete() {
      store = new Map();
      return true;
    },
  } as unknown as CacheStorage;
  return {
    cacheStorage,
    paths: () => [...store.keys()].map((key) => key.split("/").at(-1)),
    damage: (key: string, bytes: Uint8Array<ArrayBuffer>) =>
      store.set(key, new Response(bytes)),
  };
}

const contents = new Map(
  ["a", "b", "c", "d"].map((path, index) => [
    path,
    new Uint8Array(400 - index * 100).fill(index + 1),
  ]),
);

async function makeArtifacts(): Promise<PinnedModelArtifact[]> {
  return Promise.all(
    [...contents].map(async ([path, bytes]) => ({
      path,
      bytes: bytes.byteLength,
      sha256: await sha256Hex(bytes),
      contentType: "application/octet-stream",
    })),
  );
}

const pathOf = (input: unknown) =>
  String(input).slice(WHISPER_BASE_Q8_REMOTE_BASE.length);
const bodyOf = (path: string, from = 0) =>
  new Uint8Array(contents.get(path) ?? []).slice(from);

/** Sends `parts`, then breaks the connection unless `complete`. */
const stream = (parts: Uint8Array<ArrayBuffer>[], complete = true) =>
  new ReadableStream({
    pull(controller) {
      const part = parts.shift();
      if (part) controller.enqueue(part);
      else if (complete) controller.close();
      else controller.error(new TypeError("network error"));
    },
  });

async function setup(
  respond: (path: string, init: RequestInit) => Response | Promise<Response>,
) {
  const store = memoryCaches();
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) =>
    respond(pathOf(input), init ?? {}),
  );
  const options = {
    cacheStorage: store.cacheStorage,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    artifacts: await makeArtifacts(),
    retryDelayMs: 1,
  };
  return { ...store, fetchImpl, options };
}

describe("installing the speech model", () => {
  it("loads two files at a time, largest first, and stores every file", async () => {
    let open = 0;
    let most = 0;
    const { options, paths, fetchImpl } = await setup(async (path) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
      return new Response(bodyOf(path));
    });
    const seen: ModelDownloadProgress[] = [];
    await downloadWhisperModel({ ...options, onProgress: (p) => seen.push(p) });
    expect(most).toBe(2);
    expect(fetchImpl.mock.calls.map(([url]) => pathOf(url))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(paths().sort()).toEqual(["a", "b", "c", "d"]);
    expect(seen[0]).toEqual({
      stage: "downloading",
      loadedBytes: 0,
      totalBytes: 1_000,
    });
    // All bytes arrived, but the model is not installed until it was checked.
    expect(seen.at(-1)).toEqual({
      stage: "verifying",
      loadedBytes: 1_000,
      totalBytes: 1_000,
    });
  });

  it("continues a dropped transfer where it stopped", async () => {
    const ranges: unknown[] = [];
    const { options, paths } = await setup((path, init) => {
      if (path !== "a") return new Response(bodyOf(path));
      const range = (init.headers as Record<string, string> | undefined)?.Range;
      ranges.push(range);
      return range
        ? new Response(bodyOf("a", 150), { status: 206 })
        : new Response(stream([bodyOf("a").slice(0, 150)], false));
    });
    await downloadWhisperModel(options);
    expect(ranges).toEqual([undefined, "bytes=150-"]);
    expect(paths()).toContain("a");
  });

  it("starts the file over when the server ignores the range", async () => {
    let calls = 0;
    const { options, paths } = await setup((path) => {
      if (path !== "a") return new Response(bodyOf(path));
      calls += 1;
      return calls === 1
        ? new Response(stream([bodyOf("a").slice(0, 150)], false))
        : new Response(bodyOf("a"));
    });
    await downloadWhisperModel(options);
    expect(paths()).toContain("a");
  });

  it.each([
    ["changed", () => new Uint8Array(400).fill(9)],
    ["longer than pinned", () => new Uint8Array(401).fill(1)],
  ])("never stores a file that is %s", async (_case, body) => {
    const { options, paths } = await setup((path) =>
      path === "a"
        ? new Response(body())
        : new Promise((resolve) =>
            setTimeout(() => resolve(new Response(bodyOf(path))), 20),
          ),
    );
    await expect(downloadWhisperModel(options)).rejects.toThrow(
      "model_integrity_failed",
    );
    expect(paths()).not.toContain("a");
  });

  it("keeps finished files when cancelled, and fetches only the rest later", async () => {
    let hang = true;
    const { options, paths, fetchImpl } = await setup((path, init) =>
      path === "a" && hang
        ? new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          })
        : new Response(bodyOf(path)),
    );
    const controller = new AbortController();
    const first = downloadWhisperModel({
      ...options,
      signal: controller.signal,
    });
    const cancelled = expect(first).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(paths()).toHaveLength(3));
    controller.abort();
    await cancelled;
    hang = false;
    fetchImpl.mockClear();
    await downloadWhisperModel(options);
    expect(fetchImpl.mock.calls.map(([url]) => pathOf(url))).toEqual(["a"]);
  });

  describe("cancelled in the middle of a file", () => {
    const cancelHalfway = async () => {
      const ranges: unknown[] = [];
      const made = await setup((path, init) => {
        if (path !== "a") return new Response(bodyOf(path));
        const { Range } = (init.headers ?? {}) as Record<string, string>;
        ranges.push(Range);
        return Range
          ? new Response(bodyOf("a", 150), { status: 206 })
          : new Response(
              new ReadableStream({
                start: (body) => {
                  body.enqueue(bodyOf("a").slice(0, 150));
                  // As fetch does, the abort also breaks the body.
                  init.signal?.addEventListener("abort", () =>
                    body.error(new DOMException("Aborted", "AbortError")),
                  );
                },
              }),
            );
      });
      const options = { ...made.options, minPartialBytes: 100 };
      const controller = new AbortController();
      const first = downloadWhisperModel({
        ...options,
        signal: controller.signal,
      });
      const cancelled = expect(first).rejects.toMatchObject({
        name: "AbortError",
      });
      await vi.waitFor(() => expect(made.paths()).toHaveLength(3));
      controller.abort();
      await cancelled;
      return { ...made, options, ranges };
    };

    it("continues that file, and drops the kept part once it is installed", async () => {
      const { options, paths, ranges } = await cancelHalfway();
      // Asked for at once: waits until the cancelled download is put away.
      await downloadWhisperModel(options);
      expect(ranges).toEqual([undefined, "bytes=150-"]);
      expect(paths().sort()).toEqual(["a", "b", "c", "d"]);
    });

    it("rejects a damaged part, and does not use it again", async () => {
      const { options, paths, damage } = await cancelHalfway();
      await vi.waitFor(() => expect(paths()).toContain("a?partial"));
      expect(paths()).not.toContain("a");
      damage(`${cacheKeyForArtifact("a")}?partial`, new Uint8Array(150));
      await expect(downloadWhisperModel(options)).rejects.toThrow(
        "model_integrity_failed",
      );
      expect(paths()).not.toContain("a");
      expect(paths()).not.toContain("a?partial");
    });
  });

  it("shares one download, which goes on while somebody still waits", async () => {
    const { options, fetchImpl, paths } = await setup(async (path) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return new Response(bodyOf(path));
    });
    const leaving = new AbortController();
    const first = downloadWhisperModel({ ...options, signal: leaving.signal });
    const second = downloadWhisperModel(options);
    const left = expect(first).rejects.toMatchObject({ name: "AbortError" });
    leaving.abort();
    await left;
    await second;
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(paths()).toHaveLength(4);
  });

  it("does not ask again when the server refuses the file", async () => {
    const { options, fetchImpl } = await setup((path) =>
      path === "a"
        ? new Response(null, { status: 404 })
        : new Response(bodyOf(path)),
    );
    await expect(downloadWhisperModel(options)).rejects.toThrow(
      "model_http_404",
    );
    const asked = fetchImpl.mock.calls.filter(([url]) => pathOf(url) === "a");
    expect(asked).toHaveLength(1);
  });

  it("fails when the model is deleted while it is being stored", async () => {
    const { options, cacheStorage } = await setup(async (path) => {
      if (path === "d") await cacheStorage.delete(WHISPER_BASE_Q8_CACHE_NAME);
      return new Response(bodyOf(path));
    });
    await expect(downloadWhisperModel(options)).rejects.toThrow(
      "model_storage_failed",
    );
  });
});

describe("starting speech recognition", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses several threads only on an isolated page", () => {
    const navigator = { hardwareConcurrency: 8 };
    expect(recognitionThreads({ navigator })).toBe(1);
    expect(recognitionThreads({ navigator, crossOriginIsolated: true })).toBe(
      4,
    );
    expect(
      recognitionThreads({
        navigator: { hardwareConcurrency: 4 },
        crossOriginIsolated: true,
      }),
    ).toBe(2);
    expect(recognitionThreads({ crossOriginIsolated: true })).toBe(1);
  });

  async function startsWith(
    cores: number,
    answer: (threads: number) => boolean,
  ) {
    vi.stubGlobal("crossOriginIsolated", true);
    vi.stubGlobal("navigator", { hardwareConcurrency: cores });
    const { cacheStorage } = memoryCaches();
    const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
    for (const { path } of WHISPER_BASE_Q8_ARTIFACTS) {
      await cache.put(cacheKeyForArtifact(path), new Response("stored"));
    }
    const starts: unknown[] = [];
    const terminate = vi.fn();
    const engine = createWhisperLocalSttEngine({
      cacheStorage,
      createWorker: () => {
        const worker: WhisperWorkerAdapter = {
          onmessage: null,
          onerror: null,
          terminate,
          postMessage(message: WhisperWorkerRequest) {
            if (message.type !== "init") return;
            const { id, threads, preferWebGpu } = message;
            starts.push([threads, preferWebGpu]);
            queueMicrotask(() =>
              worker.onmessage?.({
                data: answer(threads)
                  ? { id, ok: true, type: "init", backend: "webgpu" }
                  : { id, ok: false, error: "threads unavailable" },
              } as MessageEvent),
            );
          },
        };
        return worker;
      },
    });
    const prepared = await engine.prepare({ language: "en" });
    expect(prepared.ok).toBe(true);
    return { starts, terminate };
  }

  it("falls back to a fresh single-threaded worker when threads fail", async () => {
    const { starts, terminate } = await startsWith(8, (n) => n === 1);
    expect(starts).toEqual([
      [4, false],
      [1, true],
    ]);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it("tries the GPU first where only a few threads are available", async () => {
    const { starts } = await startsWith(4, () => true);
    expect(starts).toEqual([[2, true]]);
  });
});
