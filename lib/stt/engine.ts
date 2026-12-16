import type { LocalSttCapability, LocalSttEngine } from "../../types/stt";
import { createWhisperLocalSttEngine } from "./whisper-engine";

export const PENDING_STT_ENGINE_ID = "pending-engine-decision-91";

/**
 * Fallback unavailable engine retained for explicit unavailable-path unit tests.
 */
export function createPendingLocalSttEngine(): LocalSttEngine {
  const unavailableStatus = (): LocalSttCapability => ({
    engineId: PENDING_STT_ENGINE_ID,
    state: "unavailable",
    timingProvenance: "unavailable",
    reasonCode: "engine_decision_pending",
    detail:
      "Local batch STT engine is unavailable. No remote or fake transcription is performed.",
  });

  return {
    id: PENDING_STT_ENGINE_ID,
    async checkAvailability(): Promise<LocalSttCapability> {
      return unavailableStatus();
    },
    async prepare(options) {
      const capability = unavailableStatus();
      options.onStateChange?.(capability);
      if (options.signal?.aborted) {
        return { ok: false, capability, cancelled: true };
      }
      return { ok: false, capability };
    },
  };
}

let activeLocalSttEngine: LocalSttEngine | null = null;
let defaultWhisperEngine: LocalSttEngine | null = null;

export function getDefaultLocalSttEngine(): LocalSttEngine {
  if (activeLocalSttEngine) return activeLocalSttEngine;
  defaultWhisperEngine ??= createWhisperLocalSttEngine();
  return defaultWhisperEngine;
}

/**
 * Allows tests or future approved engines to override the default local STT
 * engine. Passing null restores the default Whisper Base Q8 engine.
 */
export function registerLocalSttEngine(engine: LocalSttEngine | null): void {
  activeLocalSttEngine = engine;
}
