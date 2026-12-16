import type { LocalSttCapability, LocalSttEngine } from "../../types/stt";

export const PENDING_STT_ENGINE_ID = "pending-engine-decision-91";

/**
 * Default local batch STT engine adapter prior to maintainer approval under #91.
 *
 * Chrome's native Prompt API audio modality concluded NO-GO in #70, and no
 * third-party local WASM/WebGPU engine or model dependency is permitted without
 * explicit maintainer approval. This adapter truthfully reports `unavailable`
 * without downloading models, contacting remote services, or fabricating text.
 */
export function createPendingLocalSttEngine(): LocalSttEngine {
  const unavailableStatus = (): LocalSttCapability => ({
    engineId: PENDING_STT_ENGINE_ID,
    state: "unavailable",
    timingProvenance: "unavailable",
    reasonCode: "engine_decision_pending",
    detail:
      "Local batch STT engine selection is pending maintainer approval (#91). No remote or fake transcription is performed.",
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

export function getDefaultLocalSttEngine(): LocalSttEngine {
  return activeLocalSttEngine ?? createPendingLocalSttEngine();
}

/**
 * Allows an approved local STT adapter (after #91) or unit tests to register
 * a concrete local engine implementation. Passing null restores the pending
 * unavailable engine.
 */
export function registerLocalSttEngine(engine: LocalSttEngine | null): void {
  activeLocalSttEngine = engine;
}
