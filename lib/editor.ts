import type { SubtitleTrack } from "../types/subtitle";
import { textFilename } from "./subtitles/parser";

const MEMO_KEY = "editorMemo";
export const MAX_MEMO_LENGTH = 65_536;
export const MAX_DRAFT_LENGTH = 2 * 1024 * 1024;

export interface SubtitleDraft {
  id: string;
  text: string;
  originalText?: string;
  filename: string;
  track?: SubtitleTrack;
  originalTrack?: SubtitleTrack;
}

export async function getSessionMemo(): Promise<string> {
  const data = await chrome.storage.session.get(MEMO_KEY);
  const memo: unknown = data[MEMO_KEY];
  return typeof memo === "string" ? memo.slice(0, MAX_MEMO_LENGTH) : "";
}

export async function saveSessionMemo(text: string): Promise<void> {
  if (text.length > MAX_MEMO_LENGTH) throw new Error("memoTooLarge");
  if (text) await chrome.storage.session.set({ [MEMO_KEY]: text });
  else await chrome.storage.session.remove(MEMO_KEY);
}

// A row may export only its own edited text, never the independent memo
// or a different subtitle. Empty edited text is an intentional value.
export function editedTextExport(draft: SubtitleDraft | null, id: string) {
  if (!draft || draft.id !== id) return null;
  return { text: draft.text, filename: textFilename(draft.filename) };
}
