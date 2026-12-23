import type { ExtractedAudioSource } from "../../types/audio";
import type { SubtitleTimingBasis, SubtitleTrack } from "../../types/subtitle";
import { normalizeTranslationLanguageTag } from "../ai/languages";
import { NO_END } from "../audio/windowed-decoder";
import { isAutoSpeechLanguage, normalizeWhisperLanguage } from "./languages";

export const MAX_GENERATED_PER_TAB = 10;
/** Two hours of fast speech. The text counts twice: as a whole and per cue. */
export const MAX_GENERATED_TRACK_CHARS = 400_000;
export const MAX_CACHED_TRANSLATIONS_PER_RECORD = 6;
/** Records in use are kept beyond this; Chrome's own limit is 10 MB. */
export const MAX_GLOBAL_GENERATED_BYTES = 4 * 1024 * 1024;

const keyForTab = (tabId: number) => `generatedTab:${tabId}`;
const GENERATED_TAB_KEY_RE = /^generatedTab:\d+$/;
let writeQueue: Promise<void> = Promise.resolve();

export interface GeneratedCacheIdentity {
  readonly sourceType: "detected-resource" | "local-file";
  readonly pageOrigin?: string;
  readonly sourceAudioId: string;
  /** Non-reversible fingerprint of sampled PCM + media metadata (never raw audio or signed URL). */
  readonly audioFingerprint: string;
  readonly timelineOffsetMs: number;
  /** `NO_END` for what was heard of a broadcast. */
  readonly durationMs: number;
  readonly engineId: string;
  readonly modelRevision: string;
  readonly requestedLanguage: string;
  readonly outputLanguage: string;
  readonly playerId?: string;
  readonly playerMediaKey?: string;
  readonly frameId?: number;
  readonly documentId?: string;
  readonly documentRevision?: number;
  readonly timingBasis?: SubtitleTimingBasis;
}

export type AudioFingerprintMetadata = Pick<
  ExtractedAudioSource,
  | "sourceType"
  | "pageOrigin"
  | "format"
  | "durationMs"
  | "timelineOffsetMs"
  | "sampleRate"
  | "byteLength"
>;

export interface AudioFingerprintBuilder {
  /** Adds a PCM window without retaining the supplied samples. */
  update(samples: Float32Array): void;
  /** Returns the fingerprint after at least one sample has been supplied. */
  finish(): string | null;
}

export interface CachedTranslationEntry {
  readonly sourceTrackRevision: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly routeKind: "direct" | "pivot-en";
  readonly status: "complete" | "partial";
  readonly failedIds: readonly string[];
  readonly translatedTrack: SubtitleTrack;
  readonly intermediateEnglishTrack?: SubtitleTrack;
  readonly updatedAt: number;
}

export interface GeneratedTranscriptRecord {
  readonly id: string;
  readonly filename: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Immutable originally recognized subtitle track (never overwritten by edits). */
  readonly recognizedTrack: SubtitleTrack;
  /** Optional derived edited subtitle track kept separately from recognizedTrack. */
  readonly editedTrack?: SubtitleTrack;
  /** Safe session cache identity for reuse validation (no URL-only keys, no raw audio). */
  readonly cacheIdentity?: GeneratedCacheIdentity;
  /** Distinguishes complete cached tracks from partial/cancelled runs. */
  readonly status?: "complete" | "partial";
  /** Recognized spans in media time; window indices differ between renditions. */
  readonly completedRanges?: readonly (readonly [number, number])[];
  readonly failedChunkIndices?: readonly number[];
  /** Cached derived translations keyed by normalized target language tag. */
  readonly translations?: Readonly<Record<string, CachedTranslationEntry>>;
}

export interface SaveGeneratedTranscriptOptions {
  readonly cacheIdentity?: GeneratedCacheIdentity;
  readonly status?: "complete" | "partial";
  /** Recognized spans in media time; window indices differ between renditions. */
  readonly completedRanges?: readonly (readonly [number, number])[];
  readonly failedChunkIndices?: readonly number[];
  /** The user's version of this track, if they changed it. */
  readonly editedTrack?: SubtitleTrack;
  /** Stored in the same write, so cues and translation always match. */
  readonly translation?: CachedTranslationEntry;
  /** Unfinished record this one continues; kept if edits would be lost. */
  readonly continuesId?: string;
}

function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

/**
 * Creates a bounded-memory fingerprint accumulator for the complete PCM
 * recording. Callers can feed decoded windows one at a time; samples are
 * hashed immediately and never retained.
 */
export function createAudioFingerprintBuilder(
  audio: AudioFingerprintMetadata,
): AudioFingerprintBuilder | null {
  if (
    !Number.isFinite(audio.durationMs) ||
    audio.durationMs <= 0 ||
    !Number.isFinite(audio.sampleRate) ||
    audio.sampleRate <= 0
  ) {
    return null;
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  let sampleCount = 0;
  let finishedFingerprint: string | null | undefined;

  return {
    update(samples) {
      if (finishedFingerprint !== undefined || samples.length === 0) return;
      // Hash exact IEEE-754 bits (canonicalizing -0.0 to +0.0) across four
      // 32-bit lanes. The global sample index preserves window boundaries.
      const bits = new Uint32Array(
        samples.buffer,
        samples.byteOffset,
        samples.length,
      );
      for (let i = 0; i < bits.length; i += 1) {
        const sampleIndex = sampleCount + i;
        const raw = bits[i] ?? 0;
        const word = raw === 0x80000000 ? 0 : raw;
        h1 = Math.imul(h1 ^ word, 0x01000193);
        h2 = Math.imul(h2 ^ (word + sampleIndex), 0x85ebca6b);
        h3 = Math.imul(h3 ^ ((word >>> 16) | (word << 16)), 0xc2b2ae35);
        h4 = Math.imul(
          h4 ^ (word ^ Math.imul(sampleIndex, 0x27d4eb2d)),
          0x165667b1,
        );
      }
      sampleCount += bits.length;
    },
    finish() {
      if (finishedFingerprint !== undefined) return finishedFingerprint;
      if (sampleCount === 0) {
        finishedFingerprint = null;
        return finishedFingerprint;
      }

      const pcmDigest = [h1, h2, h3, h4]
        .map((lane) => (lane >>> 0).toString(16).padStart(8, "0"))
        .join("");
      const summary = [
        audio.sourceType,
        audio.pageOrigin ?? "",
        audio.format,
        Math.round(audio.durationMs),
        Math.round(audio.timelineOffsetMs),
        Math.round(audio.sampleRate),
        audio.byteLength,
        sampleCount,
        pcmDigest,
      ].join("|");
      finishedFingerprint = `${fnv1a64Hex(summary)}-${pcmDigest}`;
      return finishedFingerprint;
    },
  };
}

/**
 * Computes the same deterministic, non-reversible fingerprint for an already
 * decoded PCM buffer. Use `createAudioFingerprintBuilder` when audio is
 * decoded in bounded windows.
 */
export function computeAudioFingerprint(
  audio: Pick<AudioFingerprintMetadata, keyof AudioFingerprintMetadata> & {
    readonly samples: Float32Array;
  },
): string | null {
  if (!audio.samples || audio.samples.length === 0) return null;
  const builder = createAudioFingerprintBuilder(audio);
  if (!builder) return null;
  builder.update(audio.samples);
  return builder.finish();
}

/**
 * Computes a deterministic content+timing revision hash for a subtitle track.
 * Editing any cue text or timestamp changes the revision, selectively
 * invalidating derived cached translations without touching `recognizedTrack`.
 */
export function computeTrackContentRevision(track: SubtitleTrack): string {
  const parts: string[] = [
    track.timing,
    track.language ?? "",
    track.generated?.timingProvenance ?? "source",
  ];
  if (track.timing === "timed") {
    for (const cue of track.cues) {
      parts.push(`${cue.id}:${cue.startMs}:${cue.endMs ?? "na"}:${cue.text}`);
    }
  } else {
    parts.push(track.plainText);
  }
  return fnv1a64Hex(parts.join("\n"));
}

/**
 * Finds a safe session-cached generated record matching exact media identity,
 * origin, model revision, and requested/output speech language.
 */
export function findMatchingGeneratedCache(
  records: readonly GeneratedTranscriptRecord[],
  query: {
    readonly sourceType: "detected-resource" | "local-file";
    readonly pageOrigin?: string | undefined;
    readonly audioFingerprint: string | null;
    readonly durationMs: number;
    readonly timelineOffsetMs: number;
    readonly modelRevision: string;
    readonly requestedLanguage: string;
    readonly timingBasis?: SubtitleTimingBasis | undefined;
  },
): GeneratedTranscriptRecord | null {
  if (!query.audioFingerprint) return null;
  const autoReq = isAutoSpeechLanguage(query.requestedLanguage);
  const normalizedManual = autoReq
    ? null
    : normalizeWhisperLanguage(query.requestedLanguage);
  if (!autoReq && !normalizedManual) return null;

  for (const record of records) {
    const id = record.cacheIdentity;
    if (!id) continue;
    if (id.sourceType !== query.sourceType) continue;
    if (query.sourceType === "detected-resource") {
      if (!query.pageOrigin || id.pageOrigin !== query.pageOrigin) continue;
    }
    if (
      query.timingBasis &&
      id.timingBasis &&
      id.timingBasis !== query.timingBasis
    ) {
      continue;
    }
    if (id.audioFingerprint !== query.audioFingerprint) continue;
    if (id.durationMs !== query.durationMs) continue;
    if (id.timelineOffsetMs !== query.timelineOffsetMs) continue;
    if (id.modelRevision !== query.modelRevision) continue;

    if (autoReq) {
      if (isAutoSpeechLanguage(id.requestedLanguage)) return record;
    } else if (id.outputLanguage === normalizedManual) {
      return record;
    }
  }
  return null;
}

/**
 * What was heard of a broadcast. There is nothing to finish or to find again,
 * because the same part never plays twice.
 */
export function isBroadcastRecord(
  record: Pick<GeneratedTranscriptRecord, "cacheIdentity"> | undefined,
): boolean {
  return record?.cacheIdentity?.durationMs === NO_END;
}

/**
 * Finds the unfinished transcript on screen when the player has since switched
 * quality: the bytes (and fingerprint) differ, the recording does not. The
 * caller passes an id only while the same video is still selected.
 */
export function findResumableGeneratedRecord(
  records: readonly GeneratedTranscriptRecord[],
  recordId: string | undefined,
  query: Omit<
    Parameters<typeof findMatchingGeneratedCache>[1],
    "audioFingerprint"
  > & {
    readonly playerId?: string | null | undefined;
    readonly playerMediaKey?: string | undefined;
    readonly frameId?: number | undefined;
    readonly documentId?: string | undefined;
    readonly allowMediaKeyQualityChange?: boolean | undefined;
  },
): GeneratedTranscriptRecord | null {
  const record = records.find((item) => item.id === recordId);
  const id = record?.cacheIdentity;
  if (record?.status !== "partial" || !id) return null;
  if (query.playerId && id.playerId && query.playerId !== id.playerId) {
    return null;
  }
  if (
    query.frameId !== undefined &&
    id.frameId !== undefined &&
    query.frameId !== id.frameId
  ) {
    return null;
  }
  if (query.documentId && id.documentId && query.documentId !== id.documentId) {
    return null;
  }
  if (
    !query.allowMediaKeyQualityChange &&
    query.playerMediaKey &&
    id.playerMediaKey &&
    query.playerMediaKey !== id.playerMediaKey
  ) {
    return null;
  }
  if (Math.abs(id.durationMs - query.durationMs) > 250) return null;
  return findMatchingGeneratedCache([record], {
    ...query,
    audioFingerprint: id.audioFingerprint,
    durationMs: id.durationMs,
  });
}

/**
 * Looks up a cached translation for a record's active track (recognized or
 * edited), effective source language, and target language. Returns null if the
 * active source content/timing revision OR selected source language changed.
 */
export function findMatchingCachedTranslation(
  record: GeneratedTranscriptRecord,
  activeSourceTrack: SubtitleTrack,
  targetLanguage: string,
  effectiveSourceLanguage?: string,
): CachedTranslationEntry | null {
  const normalizedTarget =
    normalizeTranslationLanguageTag(targetLanguage) ?? targetLanguage.trim();
  if (!normalizedTarget || !record.translations) return null;
  const entry = record.translations[normalizedTarget];
  if (!entry) return null;
  const requestedSource = (
    effectiveSourceLanguage ??
    activeSourceTrack.language ??
    ""
  ).trim();
  if (requestedSource) {
    const normReqSource =
      normalizeTranslationLanguageTag(requestedSource) ?? requestedSource;
    const normEntrySource =
      normalizeTranslationLanguageTag(entry.sourceLanguage) ??
      entry.sourceLanguage.trim();
    if (normReqSource !== normEntrySource) return null;
  }
  const currentRevision = computeTrackContentRevision(activeSourceTrack);
  if (entry.sourceTrackRevision !== currentRevision) return null;
  return entry;
}

function trackCharCount(track: SubtitleTrack): number {
  const cueChars =
    track.timing === "timed"
      ? track.cues.reduce((sum, cue) => sum + cue.text.length, 0)
      : 0;
  return track.plainText.length + cueChars;
}

function stripOriginalBytes(track: SubtitleTrack): SubtitleTrack {
  // Generated/cached tracks must never carry original file bytes or raw audio.
  if (!track.original) return track;
  const { original: _omitted, ...rest } = track;
  return rest;
}

function estimateBytes(value: unknown): number {
  try {
    return JSON.stringify(value).length * 2;
  } catch {
    return MAX_GLOBAL_GENERATED_BYTES;
  }
}

async function readRecords(
  tabId: number,
): Promise<GeneratedTranscriptRecord[]> {
  const storageKey = keyForTab(tabId);
  const data = await chrome.storage.session.get(storageKey);
  const value = data[storageKey];
  return Array.isArray(value) ? (value as GeneratedTranscriptRecord[]) : [];
}

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(work);
  writeQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

/**
 * Writes a tab's records, dropping the oldest ones nobody uses to make room.
 * The written record and the one each tab shows are never dropped silently:
 * if even those do not fit, nothing changes and the caller is told.
 */
async function enforceGlobalBudgetAndWrite(
  targetTabId: number,
  targetRecords: GeneratedTranscriptRecord[],
): Promise<boolean> {
  const targetKey = keyForTab(targetTabId);
  const allEntries = new Map<string, GeneratedTranscriptRecord[]>();
  const inUse = new Set<string | null | undefined>([targetRecords[0]?.id]);

  try {
    const allData = (await chrome.storage.session.get(null)) ?? {};
    for (const [k, v] of Object.entries(allData)) {
      if (GENERATED_TAB_KEY_RE.test(k) && Array.isArray(v)) {
        allEntries.set(k, v as GeneratedTranscriptRecord[]);
      } else if (k.startsWith("panelState:")) {
        inUse.add((v as { selectedSourceId?: string | null }).selectedSourceId);
      }
    }
  } catch {
    // Ignore global read fallback in simplified test mocks.
  }

  allEntries.set(targetKey, [...targetRecords]);

  const computeTotalBytes = () => {
    let total = 0;
    for (const list of allEntries.values()) {
      total += estimateBytes(list);
    }
    return total;
  };

  // Fully evicted tab keys are tracked so they leave session storage too.
  const evictedKeys = new Set<string>();
  const evictOldest = (): boolean => {
    let oldestKey: string | null = null;
    let oldestIdx = -1;
    let oldestTs = Number.POSITIVE_INFINITY;

    for (const [k, list] of allEntries.entries()) {
      for (let i = 0; i < list.length; i += 1) {
        if (inUse.has(list[i]?.id)) continue;
        const ts = list[i]?.updatedAt ?? 0;
        if (ts < oldestTs) {
          oldestTs = ts;
          oldestKey = k;
          oldestIdx = i;
        }
      }
    }

    const list = oldestKey ? allEntries.get(oldestKey) : undefined;
    if (!oldestKey || !list) return false;
    list.splice(oldestIdx, 1);
    if (list.length === 0) {
      allEntries.delete(oldestKey);
      evictedKeys.add(oldestKey);
    }
    return true;
  };
  while (computeTotalBytes() > MAX_GLOBAL_GENERATED_BYTES) {
    if (!evictOldest()) break;
  }

  const writeAll = async () => {
    const toSet: Record<string, GeneratedTranscriptRecord[]> = {};
    const toRemove = new Set<string>(evictedKeys);
    for (const [k, list] of allEntries.entries()) {
      if (list.length === 0) toRemove.add(k);
      else toSet[k] = list;
    }
    if (!allEntries.has(targetKey)) {
      toRemove.add(targetKey);
    }
    // Removed first, so that what is written has the room.
    if (toRemove.size > 0) {
      await chrome.storage.session.remove(Array.from(toRemove));
    }
    if (Object.keys(toSet).length > 0) {
      await chrome.storage.session.set(toSet);
    }
  };

  let slimmed = false;
  while (true) {
    try {
      await writeAll();
      return true;
    } catch {
      // Chrome has less room than expected.
      if (evictOldest()) continue;
      const [newest, ...others] = allEntries.get(targetKey) ?? [];
      if (slimmed || !newest) return false;
      // Translations into other languages can be made again.
      slimmed = true;
      const [latest] = Object.values(newest.translations ?? {}).sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
      allEntries.set(targetKey, [
        {
          ...newest,
          translations: latest ? { [latest.targetLanguage]: latest } : {},
        },
        ...others,
      ]);
    }
  }
}

/** A bounded copy without file bytes, or null if it is too large to keep. */
function cleanEntry(
  entry: CachedTranslationEntry,
): CachedTranslationEntry | null {
  const translatedTrack = stripOriginalBytes(entry.translatedTrack);
  const intermediate =
    entry.intermediateEnglishTrack &&
    stripOriginalBytes(entry.intermediateEnglishTrack);
  const targetLanguage =
    normalizeTranslationLanguageTag(entry.targetLanguage) ??
    entry.targetLanguage.trim();
  if (
    !targetLanguage ||
    trackCharCount(translatedTrack) > MAX_GENERATED_TRACK_CHARS ||
    (intermediate && trackCharCount(intermediate) > MAX_GENERATED_TRACK_CHARS)
  ) {
    return null;
  }
  return {
    sourceTrackRevision: entry.sourceTrackRevision,
    sourceLanguage: entry.sourceLanguage,
    targetLanguage,
    routeKind: entry.routeKind,
    status: entry.status,
    failedIds: [...entry.failedIds],
    translatedTrack,
    ...(intermediate ? { intermediateEnglishTrack: intermediate } : {}),
    updatedAt: entry.updatedAt || Date.now(),
  };
}

function withTranslation(
  existing: GeneratedTranscriptRecord["translations"],
  entry: CachedTranslationEntry,
): Readonly<Record<string, CachedTranslationEntry>> {
  return Object.fromEntries(
    [
      ...Object.entries(existing ?? {}).filter(
        ([language]) => language !== entry.targetLanguage,
      ),
      [entry.targetLanguage, entry] as const,
    ]
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_CACHED_TRANSLATIONS_PER_RECORD),
  );
}

export async function getTabGeneratedTranscripts(
  tabId: number,
): Promise<GeneratedTranscriptRecord[]> {
  return readRecords(tabId);
}

/**
 * Stores a newly recognized generated track in bounded tab-scoped session
 * history. Returns null if the track exceeds session text limits.
 */
export async function saveGeneratedTranscript(
  tabId: number,
  recognizedTrack: SubtitleTrack,
  filename: string,
  options: SaveGeneratedTranscriptOptions = {},
): Promise<GeneratedTranscriptRecord | null> {
  if (recognizedTrack.origin !== "generated") return null;
  const sanitized = stripOriginalBytes(recognizedTrack);
  if (trackCharCount(sanitized) > MAX_GENERATED_TRACK_CHARS) return null;

  return enqueue(async () => {
    const existing = await readRecords(tabId);
    const prev = existing.find((item) => item.id === sanitized.id);
    const now = Date.now();
    // A finished transcript that is only shown again stays what it was.
    const unchanged =
      prev &&
      computeTrackContentRevision(prev.recognizedTrack) ===
        computeTrackContentRevision(sanitized)
        ? prev
        : undefined;
    const cacheIdentity = options.cacheIdentity ?? unchanged?.cacheIdentity;
    const completedRanges =
      options.completedRanges ?? unchanged?.completedRanges;
    const editedTrack = options.editedTrack ?? unchanged?.editedTrack;
    const translation = options.translation && cleanEntry(options.translation);
    // Translations of other text, as before the transcript grew, are of no use.
    const revisions = [sanitized, editedTrack].map(
      (track) => track && computeTrackContentRevision(track),
    );
    const usable = Object.fromEntries(
      Object.entries(prev?.translations ?? {}).filter(([, entry]) =>
        revisions.includes(entry.sourceTrackRevision),
      ),
    );
    const translations = translation
      ? withTranslation(usable, translation)
      : usable;
    const record: GeneratedTranscriptRecord = {
      id: sanitized.id,
      filename,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      recognizedTrack: sanitized,
      ...(cacheIdentity ? { cacheIdentity } : {}),
      ...(options.status
        ? {
            status: isBroadcastRecord({
              ...(cacheIdentity ? { cacheIdentity } : {}),
            })
              ? "complete"
              : options.status,
          }
        : {}),
      ...(completedRanges ? { completedRanges: [...completedRanges] } : {}),
      ...(options.failedChunkIndices
        ? { failedChunkIndices: [...options.failedChunkIndices] }
        : {}),
      ...(editedTrack ? { editedTrack: stripOriginalBytes(editedTrack) } : {}),
      ...(Object.keys(translations).length > 0 ? { translations } : {}),
    };
    const next = [
      record,
      ...existing.filter(
        (item) =>
          item.id !== record.id &&
          !(
            item.id === options.continuesId &&
            item.status === "partial" &&
            (!item.editedTrack || options.editedTrack)
          ),
      ),
    ].slice(0, MAX_GENERATED_PER_TAB);
    const ok = await enforceGlobalBudgetAndWrite(tabId, next);
    return ok ? record : null;
  });
}

/**
 * Saves derived edits alongside the immutable recognized track without
 * mutating or overwriting `recognizedTrack`. Existing cached translations
 * keyed to `recognizedTrack`'s revision remain intact so reverting edits
 * restores warm translation reuse cleanly.
 */
export async function updateGeneratedTranscriptEdit(
  tabId: number,
  id: string,
  editedTrack: SubtitleTrack | null,
): Promise<GeneratedTranscriptRecord | null> {
  const sanitizedEdit = editedTrack ? stripOriginalBytes(editedTrack) : null;
  if (
    sanitizedEdit &&
    trackCharCount(sanitizedEdit) > MAX_GENERATED_TRACK_CHARS
  ) {
    return null;
  }

  return enqueue(async () => {
    const existing = await readRecords(tabId);
    let updated: GeneratedTranscriptRecord | null = null;
    const next = existing.map((record) => {
      if (record.id !== id) return record;
      const { editedTrack: _prev, ...base } = record;
      updated = {
        ...base,
        updatedAt: Date.now(),
        ...(sanitizedEdit ? { editedTrack: sanitizedEdit } : {}),
      };
      return updated;
    });
    if (!updated) return null;
    const ok = await enforceGlobalBudgetAndWrite(tabId, next);
    return ok ? updated : null;
  });
}

/**
 * Caches a derived translation entry on an existing generated transcript
 * record, bounded per record and globally with deterministic LRU eviction.
 */
export async function saveGeneratedTranslation(
  tabId: number,
  id: string,
  entry: CachedTranslationEntry,
): Promise<GeneratedTranscriptRecord | null> {
  const translation = cleanEntry(entry);
  if (!translation) return null;

  return enqueue(async () => {
    const existing = await readRecords(tabId);
    let updated: GeneratedTranscriptRecord | null = null;
    const next = existing.map((record) => {
      if (record.id !== id) return record;
      updated = {
        ...record,
        updatedAt: Date.now(),
        translations: withTranslation(record.translations, translation),
      };
      return updated;
    });
    if (!updated) return null;
    const ok = await enforceGlobalBudgetAndWrite(tabId, next);
    return ok ? updated : null;
  });
}

export async function revertGeneratedTranscriptEdit(
  tabId: number,
  id: string,
): Promise<GeneratedTranscriptRecord | null> {
  return updateGeneratedTranscriptEdit(tabId, id, null);
}

export async function removeGeneratedTranscript(
  tabId: number,
  id: string,
): Promise<void> {
  await enqueue(async () => {
    const existing = await readRecords(tabId);
    const next = existing.filter((record) => record.id !== id);
    if (next.length === 0) {
      await chrome.storage.session.remove(keyForTab(tabId));
    } else {
      await chrome.storage.session.set({ [keyForTab(tabId)]: next });
    }
  });
}

/**
 * Clears only detected-resource cached transcripts for a tab (used when
 * site detection is turned OFF, keeping user-imported local-file transcripts
 * untouched until explicit clear or navigation/tab close).
 */
export async function clearDetectedGeneratedTranscripts(
  tabId: number,
): Promise<void> {
  await enqueue(async () => {
    const existing = await readRecords(tabId);
    const remaining = existing.filter(
      (record) =>
        (record.cacheIdentity?.sourceType ??
          record.recognizedTrack.generated?.sourceType) === "local-file",
    );
    if (remaining.length === existing.length) return;
    if (remaining.length === 0) {
      await chrome.storage.session.remove(keyForTab(tabId));
    } else {
      await chrome.storage.session.set({ [keyForTab(tabId)]: remaining });
    }
  });
}

export async function clearTabGeneratedTranscripts(
  tabId: number,
): Promise<void> {
  await enqueue(() => chrome.storage.session.remove(keyForTab(tabId)));
}
