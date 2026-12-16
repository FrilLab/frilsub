import type { SubtitleTrack } from "../../types/subtitle";
import { prepareTranslator, safeDestroy, translateText } from "./lifecycle";
import type {
  CapabilityStatus,
  ChromeAIGlobalScope,
  ChromeTranslatorInstance,
  LanguagePair,
} from "./types";

export interface TranslationJobResult {
  readonly track: SubtitleTrack;
  readonly failedIds: readonly string[];
  readonly cancelled: boolean;
}
export interface TranslationJobOptions {
  signal: AbortSignal;
  scope?: ChromeAIGlobalScope;
  onStateChange?: (status: CapabilityStatus) => void;
  onProgress?: (completed: number, total: number) => void;
}

async function translateBounded(
  translator: ChromeTranslatorInstance,
  input: string,
  signal: AbortSignal,
): Promise<string> {
  const samples = Array.from(input);
  const result: string[] = [];
  let cursor = 0;
  while (cursor < samples.length) {
    signal.throwIfAborted();
    let length = Math.min(2000, samples.length - cursor);
    let chunk = samples.slice(cursor, cursor + length).join("");
    while (
      translator.measureInputUsage &&
      translator.inputQuota !== undefined &&
      (await translator.measureInputUsage(chunk, { signal })) >
        translator.inputQuota
    ) {
      length = Math.floor(length / 2);
      if (!length) throw new Error("input quota exceeded");
      chunk = samples.slice(cursor, cursor + length).join("");
    }
    // Prefer a nearby whitespace or sentence boundary rather than cutting a word.
    if (cursor + length < samples.length) {
      const boundary = chunk.search(/[\s。！？.!?][^\s。！？.!?]*$/);
      if (boundary > chunk.length / 2) {
        chunk = chunk.slice(0, boundary + 1);
        length = Array.from(chunk).length;
      }
    }
    const output = await translateText(translator, chunk, { signal });
    if (chunk.trim() && !output.trim()) throw new Error("empty translation");
    result.push(output);
    cursor += length;
  }
  return result.filter(Boolean).join(" ");
}

export async function translateSubtitleTrack(
  source: SubtitleTrack,
  pair: LanguagePair,
  options: TranslationJobOptions,
): Promise<TranslationJobResult> {
  const prepared = await prepareTranslator(pair, options);
  if (!prepared.ok)
    throw new Error(prepared.cancelled ? "aborted" : prepared.status.state);
  const inputs =
    source.timing === "timed"
      ? source.cues
      : [{ id: "text", text: source.plainText }];
  const translated = new Map<string, string>();
  const failedIds: string[] = [];
  let completed = 0;
  try {
    for (const cue of inputs) {
      if (options.signal.aborted) break;
      try {
        translated.set(
          cue.id,
          await translateBounded(prepared.instance, cue.text, options.signal),
        );
      } catch {
        if (options.signal.aborted) break;
        failedIds.push(cue.id);
      }
      completed += 1;
      options.onProgress?.(completed, inputs.length);
    }
    for (const cue of inputs)
      if (!translated.has(cue.id) && !failedIds.includes(cue.id))
        failedIds.push(cue.id);
    const common = {
      ...source,
      id: `${source.id}:translated:${pair.targetLanguage}`,
      origin: "translated" as const,
      sourceTrackId: source.id,
      language: pair.targetLanguage,
      sourceLanguage: pair.sourceLanguage,
    };
    const track: SubtitleTrack =
      source.timing === "timed"
        ? {
            ...common,
            timing: "timed",
            cues: source.cues.map((cue) => ({
              ...cue,
              text: translated.get(cue.id) ?? "",
            })),
            plainText: source.cues
              .map((cue) => translated.get(cue.id) ?? "")
              .filter(Boolean)
              .join("\n"),
          }
        : {
            ...common,
            timing: "untimed",
            plainText: translated.get("text") ?? "",
          };
    return { track, failedIds, cancelled: options.signal.aborted };
  } finally {
    safeDestroy(prepared.instance);
  }
}
