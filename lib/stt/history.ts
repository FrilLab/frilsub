import type { SubtitleTrack } from "../../types/subtitle";

export const MAX_GENERATED_PER_TAB = 10;
export const MAX_GENERATED_TRACK_CHARS = 128_000;

const keyForTab = (tabId: number) => `generatedTab:${tabId}`;
let writeQueue: Promise<void> = Promise.resolve();

export interface GeneratedTranscriptRecord {
  readonly id: string;
  readonly filename: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Immutable originally recognized subtitle track (never overwritten by edits). */
  readonly recognizedTrack: SubtitleTrack;
  /** Optional derived edited subtitle track kept separately from recognizedTrack. */
  readonly editedTrack?: SubtitleTrack;
}

function trackCharCount(track: SubtitleTrack): number {
  const cueChars =
    track.timing === "timed"
      ? track.cues.reduce((sum, cue) => sum + cue.text.length, 0)
      : 0;
  return track.plainText.length + cueChars;
}

function stripOriginalBytes(track: SubtitleTrack): SubtitleTrack {
  // Generated tracks must never carry original file bytes or raw audio.
  if (!track.original) return track;
  const { original: _omitted, ...rest } = track;
  return rest;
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

export async function getTabGeneratedTranscripts(
  tabId: number,
): Promise<GeneratedTranscriptRecord[]> {
  return readRecords(tabId);
}

/**
 * Stores a newly recognized generated track in bounded tab-scoped session
 * history. Returns false if the track exceeds session text limits.
 */
export async function saveGeneratedTranscript(
  tabId: number,
  recognizedTrack: SubtitleTrack,
  filename: string,
): Promise<GeneratedTranscriptRecord | null> {
  if (recognizedTrack.origin !== "generated") return null;
  const sanitized = stripOriginalBytes(recognizedTrack);
  if (trackCharCount(sanitized) > MAX_GENERATED_TRACK_CHARS) return null;

  return enqueue(async () => {
    const existing = await readRecords(tabId);
    const now = Date.now();
    const record: GeneratedTranscriptRecord = {
      id: sanitized.id,
      filename,
      createdAt: now,
      updatedAt: now,
      recognizedTrack: sanitized,
    };
    const next = [
      record,
      ...existing.filter((item) => item.id !== record.id),
    ].slice(0, MAX_GENERATED_PER_TAB);
    await chrome.storage.session.set({ [keyForTab(tabId)]: next });
    return record;
  });
}

/**
 * Saves derived edits alongside the immutable recognized track without
 * mutating or overwriting `recognizedTrack`.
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
    await chrome.storage.session.set({ [keyForTab(tabId)]: next });
    return updated;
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

export async function clearTabGeneratedTranscripts(
  tabId: number,
): Promise<void> {
  await enqueue(() => chrome.storage.session.remove(keyForTab(tabId)));
}
