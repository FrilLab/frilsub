import type {
  CapabilityState,
  ModalityProbeResult,
  PromptExpectedModality,
  RawChromeAvailability,
  RuntimeContextKind,
  SpeechRecognitionBatchCheck,
  SttEnvironmentProbe,
  SttProbeGlobalScope,
  WebCodecsAudioSupport,
} from "./types";

const PROMPT_PROBE_CASES: ReadonlyArray<{
  id: string;
  label: string;
  expectedInputs: PromptExpectedModality[];
  expectedOutputs: PromptExpectedModality[];
}> = [
  {
    id: "text_en",
    label: "Prompt API: text (en) → text (en)",
    expectedInputs: [{ type: "text", languages: ["en"] }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
  },
  {
    id: "text_ko",
    label: "Prompt API: text (ko) → text (ko)",
    expectedInputs: [{ type: "text", languages: ["ko"] }],
    expectedOutputs: [{ type: "text", languages: ["ko"] }],
  },
  {
    id: "text_ja",
    label: "Prompt API: text (ja) → text (ja)",
    expectedInputs: [{ type: "text", languages: ["ja"] }],
    expectedOutputs: [{ type: "text", languages: ["ja"] }],
  },
  {
    id: "image_en",
    label: "Prompt API: image → text (en)",
    expectedInputs: [{ type: "image" }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
  },
  {
    id: "audio_unspecified",
    label: "Prompt API: audio (unspecified) → text",
    expectedInputs: [{ type: "audio" }],
    expectedOutputs: [{ type: "text" }],
  },
  {
    id: "audio_en",
    label: "Prompt API: text+audio → text (en)",
    expectedInputs: [{ type: "text", languages: ["en"] }, { type: "audio" }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
  },
  {
    id: "audio_ko",
    label: "Prompt API: text+audio → text (ko)",
    expectedInputs: [{ type: "text", languages: ["ko"] }, { type: "audio" }],
    expectedOutputs: [{ type: "text", languages: ["ko"] }],
  },
  {
    id: "audio_ja",
    label: "Prompt API: text+audio → text (ja)",
    expectedInputs: [{ type: "text", languages: ["ja"] }, { type: "audio" }],
    expectedOutputs: [{ type: "text", languages: ["ja"] }],
  },
];

export function mapRawAvailability(
  raw: RawChromeAvailability,
): CapabilityState {
  switch (raw) {
    case "available":
      return "ready";
    case "downloadable":
      return "downloadable";
    case "downloading":
      return "downloading";
    case "unavailable":
      return "unavailable";
  }
}

export function detectRuntimeContext(
  scope: SttProbeGlobalScope = globalThis as unknown as SttProbeGlobalScope,
): RuntimeContextKind {
  if (typeof scope.document !== "undefined") return "document";
  if (
    typeof scope.WorkerGlobalScope === "function" &&
    scope instanceof (scope.WorkerGlobalScope as new () => object)
  ) {
    return "worker";
  }
  return "unknown";
}

/**
 * Passive, read-only capability probe for #70.
 * NEVER triggers model downloads (`create()` / `install()` are never called).
 * Safe on Chrome 102+ where built-in AI APIs do not exist.
 */
export async function probeSttEnvironment(
  scope: SttProbeGlobalScope = globalThis as unknown as SttProbeGlobalScope,
): Promise<SttEnvironmentProbe> {
  const nav = scope.navigator;
  const hasLanguageModel =
    typeof scope.LanguageModel !== "undefined" &&
    typeof scope.LanguageModel.availability === "function";

  const promptApiMatrix = await probePromptApiMatrix(scope);
  const webGpu = await probeWebGpu(scope);
  const webCodecsAudio = await probeWebCodecsAudio(scope);
  const speechRecognition = await probeSpeechRecognitionBatchLimitation(scope);

  return {
    probedAtIso: new Date().toISOString(),
    context: detectRuntimeContext(scope),
    isSecureContext: Boolean(scope.isSecureContext),
    onLine: typeof nav?.onLine === "boolean" ? nav.onLine : true,
    userAgent: nav?.userAgent ?? "unknown",
    deviceMemoryGb:
      typeof nav?.deviceMemory === "number" ? nav.deviceMemory : null,
    hardwareConcurrency:
      typeof nav?.hardwareConcurrency === "number"
        ? nav.hardwareConcurrency
        : null,
    hasLanguageModel,
    hasOfflineAudioContext: typeof scope.OfflineAudioContext !== "undefined",
    webGpu,
    webCodecsAudio,
    promptApiMatrix,
    speechRecognition,
  };
}

async function probePromptApiMatrix(
  scope: SttProbeGlobalScope,
): Promise<ModalityProbeResult[]> {
  const lm = scope.LanguageModel;
  if (!lm || typeof lm.availability !== "function") {
    return PROMPT_PROBE_CASES.map((entry) => ({
      id: entry.id,
      label: entry.label,
      state: "unsupported",
      rawAvailability: null,
    }));
  }

  const results: ModalityProbeResult[] = [];
  for (const entry of PROMPT_PROBE_CASES) {
    try {
      const raw = await lm.availability({
        expectedInputs: entry.expectedInputs,
        expectedOutputs: entry.expectedOutputs,
      });
      results.push({
        id: entry.id,
        label: entry.label,
        state: mapRawAvailability(raw),
        rawAvailability: raw,
      });
    } catch (error) {
      results.push({
        id: entry.id,
        label: entry.label,
        state: "failure",
        rawAvailability: null,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}

async function probeWebGpu(
  scope: SttProbeGlobalScope,
): Promise<SttEnvironmentProbe["webGpu"]> {
  const gpu = scope.navigator?.gpu;
  if (!gpu || typeof gpu.requestAdapter !== "function") {
    return {
      available: false,
      vendor: null,
      architecture: null,
      maxBufferSize: null,
    };
  }
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      return {
        available: false,
        vendor: null,
        architecture: null,
        maxBufferSize: null,
      };
    }
    return {
      available: true,
      vendor: adapter.info?.vendor ?? null,
      architecture: adapter.info?.architecture ?? null,
      maxBufferSize:
        typeof adapter.limits?.maxBufferSize === "number"
          ? adapter.limits.maxBufferSize
          : null,
    };
  } catch {
    return {
      available: false,
      vendor: null,
      architecture: null,
      maxBufferSize: null,
    };
  }
}

async function probeWebCodecsAudio(
  scope: SttProbeGlobalScope,
): Promise<WebCodecsAudioSupport> {
  const decoder = scope.AudioDecoder;
  if (!decoder || typeof decoder.isConfigSupported !== "function") {
    return { available: false, mp3: null, aac: null, opus: null, pcm: null };
  }

  const check = async (
    codec: string,
    sampleRate: number,
    numberOfChannels: number,
  ): Promise<boolean | null> => {
    try {
      const result = await decoder.isConfigSupported({
        codec,
        sampleRate,
        numberOfChannels,
      });
      return Boolean(result.supported);
    } catch {
      return false;
    }
  };

  return {
    available: true,
    mp3: await check("mp3", 16_000, 1),
    aac: await check("mp4a.40.2", 44_100, 2),
    opus: await check("opus", 48_000, 1),
    pcm: await check("pcm-s16", 16_000, 1),
  };
}

async function probeSpeechRecognitionBatchLimitation(
  scope: SttProbeGlobalScope,
): Promise<SpeechRecognitionBatchCheck> {
  const sr = scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
  const offlineHasStreamDest =
    typeof scope.OfflineAudioContext?.prototype
      ?.createMediaStreamDestination === "function";

  const localAvailabilityByLang: Record<string, string> = {};
  const hasLocalAvailabilityApi = typeof sr?.available === "function";
  if (sr && hasLocalAvailabilityApi && sr.available) {
    for (const lang of ["en-US", "ko-KR", "ja-JP"]) {
      try {
        localAvailabilityByLang[lang] = await sr.available({
          langs: [lang],
          processLocally: true,
        });
      } catch (error) {
        localAvailabilityByLang[lang] =
          error instanceof Error ? `error:${error.name}` : "error";
      }
    }
  }

  return {
    present: Boolean(sr),
    hasLocalAvailabilityApi,
    localAvailabilityByLang,
    supportsOfflineAudioBufferBatch: false,
    offlineAudioContextHasMediaStreamDest: offlineHasStreamDest,
    batchIneligibilityReason:
      "Web Speech API requires a live MediaStreamTrack or microphone and processes at 1.0x real time; OfflineAudioContext cannot emit a MediaStreamTrack and no exact media timestamps are returned.",
  };
}
