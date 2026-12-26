import {
  isAutoSpeechLanguage,
  normalizeWhisperLanguage,
  WHISPER_AUTO_LANGUAGE,
  WHISPER_CATALOG_LANGUAGES,
  WHISPER_LANGUAGE_NAMES,
  WHISPER_MODEL_LANGUAGES,
  WHISPER_SUPPORTED_LANGUAGES,
  type WhisperLanguageSelection,
  type WhisperSupportedLanguage,
} from "./languages";

/** A chunk was given up on request; the model is still usable. */
export const STT_INTERRUPTED = "stt_interrupted";
/** The worker is gone and did not come back; nothing more can be recognized. */
export const STT_ENGINE_LOST = "stt_engine_lost";

export {
  isAutoSpeechLanguage,
  normalizeWhisperLanguage,
  WHISPER_AUTO_LANGUAGE,
  WHISPER_CATALOG_LANGUAGES,
  WHISPER_LANGUAGE_NAMES,
  WHISPER_MODEL_LANGUAGES,
  WHISPER_SUPPORTED_LANGUAGES,
  type WhisperLanguageSelection,
  type WhisperSupportedLanguage,
};

export interface PinnedModelArtifact {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly contentType: string;
}

export const WHISPER_BASE_Q8_ENGINE_ID = "whisper-base-q8";
export const WHISPER_BASE_Q8_MODEL_ID = "onnx-community/whisper-base";
export const WHISPER_BASE_Q8_REVISION =
  "27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c";
export const WHISPER_BASE_Q8_CACHE_NAME = "frilsub-stt-whisper-base-q8-v1";
export const WHISPER_BASE_Q8_REMOTE_BASE = `https://huggingface.co/${WHISPER_BASE_Q8_MODEL_ID}/resolve/${WHISPER_BASE_Q8_REVISION}/`;

/**
 * Exact pinned artifacts and SHA-256 digests for multilingual Whisper Base Q8
 * (`onnx-community/whisper-base` @ `27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c`).
 * Upstream OpenAI Whisper Base weights: MIT. ONNX conversion repo: Apache-2.0.
 */
export const WHISPER_BASE_Q8_ARTIFACTS: readonly PinnedModelArtifact[] = [
  {
    path: "config.json",
    bytes: 2_243,
    sha256: "f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b",
    contentType: "application/json",
  },
  {
    path: "generation_config.json",
    bytes: 3_832,
    sha256: "61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0",
    contentType: "application/json",
  },
  {
    path: "preprocessor_config.json",
    bytes: 339,
    sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
    contentType: "application/json",
  },
  {
    path: "tokenizer.json",
    bytes: 2_480_466,
    sha256: "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
    contentType: "application/json",
  },
  {
    path: "tokenizer_config.json",
    bytes: 282_682,
    sha256: "2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573",
    contentType: "application/json",
  },
  {
    path: "onnx/encoder_model_quantized.onnx",
    bytes: 23_201_314,
    sha256: "5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46",
    contentType: "application/octet-stream",
  },
  {
    path: "onnx/decoder_model_merged_quantized.onnx",
    bytes: 53_693_315,
    sha256: "fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b",
    contentType: "application/octet-stream",
  },
];

export const WHISPER_BASE_Q8_TOTAL_BYTES = WHISPER_BASE_Q8_ARTIFACTS.reduce(
  (sum, artifact) => sum + artifact.bytes,
  0,
);

const ARTIFACT_BY_PATH: ReadonlyMap<string, PinnedModelArtifact> = new Map(
  WHISPER_BASE_Q8_ARTIFACTS.map((artifact) => [artifact.path, artifact]),
);

export function cacheKeyForArtifact(path: string): string {
  return `https://frilsub.local/models/${WHISPER_BASE_Q8_MODEL_ID}/${WHISPER_BASE_Q8_REVISION}/${path}`;
}

/** Holds the start of an unfinished file. Never read by speech recognition. */
const partialKeyForArtifact = (path: string) =>
  `${cacheKeyForArtifact(path)}?partial`;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyArtifactIntegrity(
  artifact: PinnedModelArtifact,
  bytes: Uint8Array,
): Promise<boolean> {
  if (bytes.byteLength !== artifact.bytes) return false;
  const actual = await sha256Hex(bytes);
  return actual === artifact.sha256;
}

async function missingArtifacts(
  cacheStorage: CacheStorage,
  artifacts: readonly PinnedModelArtifact[],
): Promise<PinnedModelArtifact[]> {
  const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
  const stored = await Promise.all(
    artifacts.map(({ path }) => cache.match(cacheKeyForArtifact(path))),
  );
  return artifacts.filter((_, index) => !stored[index]);
}

/**
 * Passive check for whether all pinned Whisper Base Q8 artifacts are stored
 * locally in Cache API. Performs zero network requests.
 */
export async function isWhisperModelCached(
  cacheStorage: CacheStorage | undefined = globalThis.caches,
): Promise<boolean> {
  if (!cacheStorage) return false;
  try {
    return (
      (await missingArtifacts(cacheStorage, WHISPER_BASE_Q8_ARTIFACTS))
        .length === 0
    );
  } catch {
    return false;
  }
}

/** Bytes of pinned artifacts stored locally, including an unfinished download. */
export async function storedWhisperModelBytes(
  cacheStorage: CacheStorage | undefined = globalThis.caches,
): Promise<number> {
  if (!cacheStorage || !(await cacheStorage.has(WHISPER_BASE_Q8_CACHE_NAME))) {
    return 0;
  }
  const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
  let total = 0;
  for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
    if (await cache.match(cacheKeyForArtifact(artifact.path))) {
      total += artifact.bytes;
    } else {
      const partial = await cache.match(partialKeyForArtifact(artifact.path));
      total += Number(partial?.headers.get("content-length") ?? 0);
    }
  }
  return total;
}

export interface ModelDownloadProgress {
  /** `verifying` once every byte arrived but not every file is checked. */
  readonly stage: "downloading" | "verifying";
  readonly loadedBytes: number;
  readonly totalBytes: number;
}

export interface DownloadWhisperModelOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: ModelDownloadProgress) => void;
  readonly fetchImpl?: typeof fetch;
  readonly cacheStorage?: CacheStorage;
  /** Files to install; the pinned model unless a test says otherwise. */
  readonly artifacts?: readonly PinnedModelArtifact[];
  /** Pause before a dropped transfer continues. Defaults to 1s. */
  readonly retryDelayMs?: number;
  /** Smallest unfinished file worth keeping. Defaults to 1 MB. */
  readonly minPartialBytes?: number;
}

const MAX_CONCURRENT_TRANSFERS = 2;
const MAX_TRANSFER_RETRIES = 3;
const PROGRESS_INTERVAL_MS = 200;
/** Less than this is quicker to fetch again than to keep. */
const MIN_PARTIAL_BYTES = 1024 * 1024;

interface Transfer {
  readonly bytes: Uint8Array<ArrayBuffer>;
  received: number;
}

/** A server answer that asking again will not change. */
class FinalTransferError extends Error {}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Reads one file into memory, continuing where an earlier transfer stopped. */
async function transferArtifact(
  artifact: PinnedModelArtifact,
  transfer: Transfer,
  options: {
    readonly signal: AbortSignal;
    readonly fetchFn: typeof fetch;
    readonly retryDelayMs: number;
    readonly onReceived: () => void;
  },
): Promise<void> {
  const { signal, fetchFn, onReceived } = options;
  const { bytes } = transfer;
  const add = (part: Uint8Array) => {
    if (transfer.received + part.byteLength > bytes.byteLength) {
      throw new FinalTransferError("model_integrity_failed");
    }
    bytes.set(part, transfer.received);
    transfer.received += part.byteLength;
    onReceived();
  };

  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    const resumedAt = transfer.received;
    try {
      const response = await fetchFn(
        `${WHISPER_BASE_Q8_REMOTE_BASE}${artifact.path}`,
        {
          method: "GET",
          credentials: "omit",
          referrerPolicy: "no-referrer",
          cache: "no-store",
          signal,
          ...(resumedAt > 0
            ? { headers: { Range: `bytes=${resumedAt}-` } }
            : {}),
        },
      );
      if (!response.ok) {
        const message = `model_http_${response.status}`;
        const temporary =
          response.status >= 500 || [408, 429].includes(response.status);
        throw temporary ? new Error(message) : new FinalTransferError(message);
      }
      // Without a partial answer the server sends the file from its start.
      if (response.status !== 206) transfer.received = 0;
      if (response.body) {
        const reader = response.body.getReader();
        try {
          for (;;) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            add(value);
          }
        } catch (error) {
          await reader.cancel().catch(() => undefined);
          throw error;
        }
      } else {
        add(new Uint8Array(await response.arrayBuffer()));
      }
      if (transfer.received === bytes.byteLength) return;
      throw new Error("model_integrity_failed");
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof FinalTransferError ||
        attempt >= MAX_TRANSFER_RETRIES
      ) {
        throw error;
      }
      // Continuing got nowhere, so the next attempt asks for the whole file.
      if (transfer.received === resumedAt) transfer.received = 0;
      await pause(options.retryDelayMs * (attempt + 1), signal);
    }
  }
}

/**
 * Fetches the missing files, two at a time. Each file is stored only after its
 * exact length and SHA-256 were verified, so a retry keeps the finished ones.
 */
async function installModel(
  cacheStorage: CacheStorage,
  options: DownloadWhisperModelOptions,
  controller: AbortController,
  report: (progress: ModelDownloadProgress) => void,
): Promise<void> {
  const { signal } = controller;
  const artifacts = options.artifacts ?? WHISPER_BASE_Q8_ARTIFACTS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") throw new Error("fetch_unavailable");

  const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
  const missing = await missingArtifacts(cacheStorage, artifacts);
  const totalBytes = artifacts.reduce((sum, { bytes }) => sum + bytes, 0);
  const storedBytes =
    totalBytes - missing.reduce((sum, { bytes }) => sum + bytes, 0);
  const transfers = new Map<string, Transfer>();
  for (const { path, bytes } of missing) {
    const transfer: Transfer = { bytes: new Uint8Array(bytes), received: 0 };
    transfers.set(path, transfer);
    const partial = await cache.match(partialKeyForArtifact(path));
    const kept = partial ? new Uint8Array(await partial.arrayBuffer()) : null;
    if (kept && kept.byteLength < bytes) {
      transfer.bytes.set(kept);
      transfer.received = kept.byteLength;
    }
  }

  let reportedAt = 0;
  let reportedStage = "";
  const progress = () => {
    const loadedBytes = [...transfers.values()].reduce(
      (sum, { received }) => sum + received,
      storedBytes,
    );
    const stage = loadedBytes >= totalBytes ? "verifying" : "downloading";
    const now = Date.now();
    if (stage === reportedStage && now - reportedAt < PROGRESS_INTERVAL_MS) {
      return;
    }
    reportedAt = now;
    reportedStage = stage;
    report({ stage, loadedBytes, totalBytes });
  };
  if (missing.length > 0) progress();

  // Largest first, so the biggest file never starts last on its own.
  const queue = [...missing].sort((a, b) => b.bytes - a.bytes);
  const transferNext = async () => {
    for (
      let artifact = queue.shift();
      artifact !== undefined;
      artifact = queue.shift()
    ) {
      const { path } = artifact;
      const transfer = transfers.get(path);
      if (!transfer) continue;
      const { bytes } = transfer;
      const partialKey = partialKeyForArtifact(path);
      try {
        await transferArtifact(artifact, transfer, {
          signal,
          fetchFn,
          retryDelayMs: options.retryDelayMs ?? 1_000,
          onReceived: progress,
        });
      } catch (error) {
        if (
          !(error instanceof FinalTransferError) &&
          transfer.received >= (options.minPartialBytes ?? MIN_PARTIAL_BYTES)
        ) {
          const kept = bytes.slice(0, transfer.received);
          await cache
            .put(
              partialKey,
              new Response(kept, {
                headers: { "content-length": String(kept.byteLength) },
              }),
            )
            .catch(() => undefined);
        }
        throw error;
      }
      const valid = await verifyArtifactIntegrity(artifact, bytes);
      // Finished or damaged: either way the kept start is of no more use.
      await cache.delete(partialKey);
      if (!valid) throw new Error("model_integrity_failed");
      signal.throwIfAborted();
      await cache.put(
        cacheKeyForArtifact(path),
        new Response(bytes, {
          status: 200,
          headers: {
            "content-type": artifact.contentType,
            "content-length": String(artifact.bytes),
          },
        }),
      );
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: MAX_CONCURRENT_TRANSFERS }, () =>
      transferNext().catch((error: unknown) => {
        // The other transfer cannot complete the model on its own.
        controller.abort(error);
        throw error;
      }),
    ),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw signal.reason ?? failed.reason;

  // The user may have deleted the model while it was being stored.
  if ((await missingArtifacts(cacheStorage, artifacts)).length > 0) {
    throw new Error("model_storage_failed");
  }
}

interface SharedInstall {
  readonly promise: Promise<void>;
  readonly controller: AbortController;
  readonly listeners: Set<(progress: ModelDownloadProgress) => void>;
  last: ModelDownloadProgress | null;
  waiting: number;
}

const runningInstalls = new WeakMap<CacheStorage, SharedInstall>();

/**
 * Explicitly user-initiated download of pinned Whisper Base Q8 model data.
 * Callers that ask at the same time share one download, which stops once all
 * of them have cancelled.
 */
export async function downloadWhisperModel(
  options: DownloadWhisperModelOptions = {},
): Promise<void> {
  const cacheStorage = options.cacheStorage ?? globalThis.caches;
  if (!cacheStorage) throw new Error("cache_unavailable");
  options.signal?.throwIfAborted();

  const previous = runningInstalls.get(cacheStorage);
  let install = previous;
  if (!install || install.controller.signal.aborted) {
    const controller = new AbortController();
    const listeners: SharedInstall["listeners"] = new Set();
    const started: SharedInstall = {
      controller,
      listeners,
      last: null,
      waiting: 0,
      // A cancelled download first puts away what it has, to continue from.
      promise: Promise.resolve(previous?.promise)
        .catch(() => undefined)
        .then(() =>
          installModel(cacheStorage, options, controller, (progress) => {
            started.last = progress;
            for (const listener of listeners) listener(progress);
          }),
        )
        .finally(() => {
          if (runningInstalls.get(cacheStorage) === started) {
            runningInstalls.delete(cacheStorage);
          }
        }),
    };
    install = started;
    runningInstalls.set(cacheStorage, started);
  }

  const shared = install;
  const { onProgress, signal } = options;
  shared.waiting += 1;
  if (onProgress) {
    shared.listeners.add(onProgress);
    if (shared.last) onProgress(shared.last);
  }
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      shared.promise.then(resolve, reject);
    });
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    if (onProgress) shared.listeners.delete(onProgress);
    shared.waiting -= 1;
    if (shared.waiting === 0) {
      shared.controller.abort(new DOMException("Aborted", "AbortError"));
    }
  }
}

export async function deleteWhisperModelCache(
  cacheStorage: CacheStorage | undefined = globalThis.caches,
): Promise<boolean> {
  if (!cacheStorage) return false;
  return cacheStorage.delete(WHISPER_BASE_Q8_CACHE_NAME);
}

/**
 * Extracts a pinned Whisper artifact path from a Transformers.js local model
 * request URL (`/models/onnx-community/whisper-base/<path>`).
 */
export function resolvePinnedArtifactPath(urlString: string): string | null {
  const marker = `/models/${WHISPER_BASE_Q8_MODEL_ID}/`;
  const idx = urlString.indexOf(marker);
  if (idx < 0) return null;
  const rel = urlString
    .slice(idx + marker.length)
    .split(/[?#]/, 1)[0]
    ?.replace(/^\/+/, "");
  if (!rel || !ARTIFACT_BY_PATH.has(rel)) return null;
  return rel;
}

/**
 * Strictly local-only fetch adapter passed to Transformers.js during inference.
 * Serves ONNX runtime assets from the extension bundle (`/ort/`) and verified
 * model weights exclusively from Cache API (never performing outbound network
 * requests during transcription).
 */
export function createLocalOnlyModelFetch(
  extensionOrigin: string,
  cacheStorage: CacheStorage = globalThis.caches,
  nativeFetch: typeof fetch = globalThis.fetch.bind(globalThis),
): typeof fetch {
  let cachePromise: Promise<Cache> | null = null;
  const openCache = () => {
    cachePromise ??= cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
    return cachePromise;
  };

  return async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const resolvedUrl = rawUrl.startsWith("/")
      ? new URL(rawUrl, extensionOrigin).href
      : rawUrl;

    // Allow bundled local ONNX Runtime assets inside this extension only.
    if (
      resolvedUrl.startsWith(`${extensionOrigin}/assets/`) ||
      resolvedUrl.startsWith(`${extensionOrigin}/ort/`)
    ) {
      return nativeFetch(resolvedUrl, init);
    }

    const artifactPath = resolvePinnedArtifactPath(resolvedUrl);
    if (!artifactPath) {
      return new Response("Not Found", { status: 404 });
    }

    // Serve strictly from verified local Cache API (zero remote network access).
    const cache = await openCache();
    const cached = await cache.match(cacheKeyForArtifact(artifactPath));
    if (cached) return cached.clone();

    return new Response("Model artifact not cached locally", { status: 404 });
  };
}
