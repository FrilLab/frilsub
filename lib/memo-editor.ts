import type { SubtitleViewMode } from "./video/panel-state";

/** Key that translates the text in the manual editor, and shows it again. */
export const MEMO_SHORTCUTS = [
  "shift-enter",
  "mod-enter",
  "enter",
  "off",
] as const;
export type MemoShortcut = (typeof MEMO_SHORTCUTS)[number];
export const DEFAULT_MEMO_SHORTCUT: MemoShortcut = "shift-enter";

export function normalizeMemoShortcut(value: unknown): MemoShortcut {
  return MEMO_SHORTCUTS.find((it) => it === value) ?? DEFAULT_MEMO_SHORTCUT;
}

/** Key names, the same in every display language. Empty when switched off. */
export function memoShortcutKeys(
  shortcut: MemoShortcut,
  mac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform),
): { readonly translate: string; readonly newLine: string } {
  const translate = {
    "shift-enter": "Shift + Enter",
    "mod-enter": mac ? "⌘ + Enter" : "Ctrl + Enter",
    enter: "Enter",
    off: "",
  }[shortcut];
  return {
    translate,
    newLine: shortcut === "enter" ? "Shift + Enter" : "Enter",
  };
}

export interface MemoKey {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

/** Whether these are the shortcut's keys. Says nothing about a composition. */
export function isMemoShortcut(
  event: MemoKey,
  shortcut: MemoShortcut,
): boolean {
  // An input method reports its own key instead of Enter.
  const enter =
    event.key === "Enter" ||
    event.code === "Enter" ||
    event.code === "NumpadEnter";
  if (!enter || event.altKey || shortcut === "off") return false;
  const mod = event.ctrlKey || event.metaKey;
  if (shortcut === "enter") return !event.shiftKey && !mod;
  if (shortcut === "shift-enter") return event.shiftKey && !mod;
  return mod && !event.shiftKey;
}

/** Whether an input method is using this key for itself. */
export function isComposingKey(event: {
  readonly isComposing: boolean;
  readonly keyCode: number;
}): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** Keys that select or move, which an input method may report as its own. */
export function isNavigationKey(event: MemoKey): boolean {
  return (
    event.ctrlKey ||
    event.metaKey ||
    /^(?:Shift|Control|Alt|Meta|Caps|Arrow|Home|End|Page|Tab|Escape)/.test(
      event.code ?? "",
    )
  );
}

export interface MemoSelection {
  readonly start: number;
  readonly end: number;
}

/** Puts input into the original text; what does not fit is left out of it. */
export function insertIntoMemo(
  text: string,
  selection: MemoSelection | null,
  input: string,
  maxLength: number,
): { readonly text: string; readonly caret: number } {
  const start = Math.min(selection?.start ?? text.length, text.length);
  const end = Math.max(start, Math.min(selection?.end ?? start, text.length));
  const room = Math.max(0, maxLength - (text.length - (end - start)));
  const added = input.replace(/\r\n?/g, "\n").slice(0, room);
  return {
    text: text.slice(0, start) + added + text.slice(end),
    caret: start + added.length,
  };
}

export interface MemoTranslation {
  readonly text: string;
  readonly sourceLanguage: string;
}

/**
 * The last few translations of the open popup, and the one being made. The key
 * holds the whole text and pair, so a changed text can never match an old one.
 */
export function createMemoTranslations(limit = 8) {
  const done = new Map<string, MemoTranslation>();
  return {
    keyOf: (text: string, source: string, target: string) =>
      JSON.stringify([text, source, target]),
    get: (key: string) => done.get(key),
    set(key: string, translation: MemoTranslation) {
      done.delete(key);
      done.set(key, translation);
      const oldest = done.keys().next().value;
      if (done.size > limit && oldest !== undefined) done.delete(oldest);
    },
  };
}

/** Tooltip of the translation icon next to the manual editor. */
export function memoToggleHint(
  view: SubtitleViewMode,
  shortcut: MemoShortcut,
  text: {
    readonly translate: string;
    readonly original: string;
    readonly newLine: string;
  },
): string {
  const keys = memoShortcutKeys(shortcut);
  const action = view === "translated" ? text.original : text.translate;
  if (!keys.translate) return action;
  const first = `${action} · ${keys.translate}`;
  return view === "translated"
    ? first
    : `${first}\n${text.newLine} · ${keys.newLine}`;
}
