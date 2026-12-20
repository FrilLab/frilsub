import type { LiveAudioState } from "../audio/live-window-source";
import type { ProgressiveJobSnapshot } from "./progressive-pipeline";

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** What a running subtitle job is doing right now. */
export type JobActivity =
  | "waiting_audio"
  | "initializing"
  | "detecting"
  | "recognizing"
  | "downloading_translation"
  | "translating"
  | "finalizing";

export interface GenerationProgress {
  readonly activity: JobActivity;
  /** Share of the whole job, never 100 while it still runs. */
  readonly percent: number | null;
}

/** Bar share kept for translating what was already recognized. */
const TRANSLATION_SHARE = 0.1;

/**
 * Describes a running generation job. Audio that was read to its end does not
 * finish the job: recognition and translation of the last cues still follow.
 */
export function describeGeneration(
  snap: ProgressiveJobSnapshot | null,
  heard: LiveAudioState | null,
): GenerationProgress {
  const translating =
    snap?.mode === "generate-and-translate" &&
    (snap.translationStage === "preparing" ||
      snap.translationStage === "downloading" ||
      snap.translationStage === "processing");
  const handled = snap
    ? snap.completedTranslatedCues + snap.failedTranslationCueIds.length
    : 0;
  const found = snap?.completedOriginalCues ?? 0;

  const activity = ((): JobActivity => {
    if (snap?.recognitionDone) {
      if (translating && snap.translationStage === "downloading") {
        return "downloading_translation";
      }
      return translating && handled < found ? "translating" : "finalizing";
    }
    if (heard === "waiting" || heard === "muted") return "waiting_audio";
    if (heard === "ended") return "finalizing";
    if (!snap || snap.phase === "preparing") return "initializing";
    if (snap.phase === "detecting_language") return "detecting";
    return "recognizing";
  })();

  if (!snap || snap.totalDurationMs <= 0) return { activity, percent: null };
  const audio = snap.recognitionDone
    ? 1
    : Math.min(1, snap.completedAudioDurationMs / snap.totalDurationMs);
  const translated = found > 0 ? Math.min(1, handled / found) : 0;
  const share = translating
    ? audio * (1 - TRANSLATION_SHARE + TRANSLATION_SHARE * translated)
    : audio;
  return { activity, percent: Math.min(99, Math.round(share * 100)) };
}
