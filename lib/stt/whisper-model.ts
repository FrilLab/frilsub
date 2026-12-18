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

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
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

/**
 * Passive check for whether all pinned Whisper Base Q8 artifacts are stored
 * locally in Cache API. Performs zero network requests.
 */
export async function isWhisperModelCached(
  cacheStorage: CacheStorage | undefined = globalThis.caches,
): Promise<boolean> {
  if (!cacheStorage) return false;
  try {
    const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
    for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
      const match = await cache.match(cacheKeyForArtifact(artifact.path));
      if (!match) return false;
    }
    return true;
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
    }
  }
  return total;
}

export interface DownloadWhisperModelOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (
    ratio: number,
    loadedBytes: number,
    totalBytes: number,
  ) => void;
  readonly fetchImpl?: typeof fetch;
  readonly cacheStorage?: CacheStorage;
}

/**
 * Explicitly user-initiated download of pinned Whisper Base Q8 model data.
 * Verifies exact byte length and SHA-256 integrity of every artifact before
 * caching locally for offline inference.
 */
export async function downloadWhisperModel(
  options: DownloadWhisperModelOptions = {},
): Promise<void> {
  const cacheStorage = options.cacheStorage ?? globalThis.caches;
  if (!cacheStorage) {
    throw new Error("cache_unavailable");
  }
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new Error("fetch_unavailable");
  }

  const cache = await cacheStorage.open(WHISPER_BASE_Q8_CACHE_NAME);
  let completedBytes = 0;

  // Count already-cached artifacts first so retries resume cleanly.
  const missing: PinnedModelArtifact[] = [];
  for (const artifact of WHISPER_BASE_Q8_ARTIFACTS) {
    options.signal?.throwIfAborted();
    const existing = await cache.match(cacheKeyForArtifact(artifact.path));
    if (existing) {
      completedBytes += artifact.bytes;
    } else {
      missing.push(artifact);
    }
  }

  options.onProgress?.(
    Math.min(1, completedBytes / WHISPER_BASE_Q8_TOTAL_BYTES),
    completedBytes,
    WHISPER_BASE_Q8_TOTAL_BYTES,
  );

  for (const artifact of missing) {
    options.signal?.throwIfAborted();
    const url = `${WHISPER_BASE_Q8_REMOTE_BASE}${artifact.path}`;
    const response = await fetchFn(url, {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) {
      throw new Error(`model_http_${response.status}`);
    }

    let bytes: Uint8Array;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      try {
        while (true) {
          options.signal?.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > artifact.bytes) {
            await reader.cancel();
            throw new Error("model_integrity_failed");
          }
          chunks.push(value);
          options.onProgress?.(
            Math.min(
              1,
              (completedBytes + received) / WHISPER_BASE_Q8_TOTAL_BYTES,
            ),
            completedBytes + received,
            WHISPER_BASE_Q8_TOTAL_BYTES,
          );
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      }
      bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      bytes = new Uint8Array(await response.arrayBuffer());
    }

    options.signal?.throwIfAborted();
    const valid = await verifyArtifactIntegrity(artifact, bytes);
    if (!valid) {
      throw new Error("model_integrity_failed");
    }

    const storedBytes = new Uint8Array(bytes.byteLength);
    storedBytes.set(bytes);
    await cache.put(
      cacheKeyForArtifact(artifact.path),
      new Response(storedBytes.buffer, {
        status: 200,
        headers: {
          "content-type": artifact.contentType,
          "content-length": String(artifact.bytes),
        },
      }),
    );

    completedBytes += artifact.bytes;
    options.onProgress?.(
      Math.min(1, completedBytes / WHISPER_BASE_Q8_TOTAL_BYTES),
      completedBytes,
      WHISPER_BASE_Q8_TOTAL_BYTES,
    );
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
