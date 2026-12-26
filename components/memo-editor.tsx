import { useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import {
  insertIntoMemo,
  isComposingKey,
  isMemoShortcut,
  isNavigationKey,
  type MemoSelection,
  type MemoShortcut,
} from "../lib/memo-editor";
import { uiMessage } from "../lib/ui-locale";
import type { SubtitleViewMode } from "../lib/video/panel-state";
import { Textarea } from "./ui/textarea";

/**
 * The manual text and its translation in one place. The translation can be
 * selected and copied; any edit goes into the original text instead.
 */
export function MemoEditor({
  view,
  original,
  translation,
  maxLength,
  shortcut,
  placeholder,
  onChange,
  onTranslate,
  onShowOriginal,
}: {
  view: SubtitleViewMode;
  original: string;
  translation: string;
  maxLength: number;
  shortcut: MemoShortcut;
  placeholder: string;
  /** New original text; the original is then the text on screen. */
  onChange: (text: string) => void;
  onTranslate: () => void;
  onShowOriginal: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  /** Where the user was in the original text. */
  const selectionRef = useRef<MemoSelection | null>(null);
  /** The shortcut was pressed while an input method still held the text. */
  const pressedRef = useRef(false);
  const translated = view === "translated";

  // Before the browser handles the key that caused the change.
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    if (translated) {
      field.setSelectionRange(0, 0);
      field.scrollTop = 0;
      return;
    }
    const end = field.value.length;
    const { start, end: to } = selectionRef.current ?? { start: end, end };
    field.setSelectionRange(Math.min(start, end), Math.min(to, end));
  }, [translated]);

  const runShortcut = () => {
    if (translated) onShowOriginal();
    else onTranslate();
  };

  const onBeforeInput = (event: InputEvent) => {
    if (event.inputType === "insertLineBreak" && pressedRef.current) {
      // Korean input ends with the key itself, which then would break the line.
      pressedRef.current = false;
      event.preventDefault();
      runShortcut();
      return;
    }
    if (!translated || event.isComposing) return;
    event.preventDefault();
    const input =
      event.inputType === "insertLineBreak"
        ? "\n"
        : (event.data ?? event.dataTransfer?.getData("text/plain") ?? "");
    if (!event.inputType.startsWith("insert") || !input) {
      // Deleting from the translation must not delete from the original.
      onShowOriginal();
      return;
    }
    const next = insertIntoMemo(
      original,
      selectionRef.current,
      input,
      maxLength,
    );
    selectionRef.current = { start: next.caret, end: next.caret };
    onChange(next.text);
  };
  // React's own `onBeforeInput` is another event, without the kind of input.
  const beforeInputRef = useRef(onBeforeInput);
  beforeInputRef.current = onBeforeInput;
  useEffect(() => {
    const field = ref.current;
    const listener = (event: InputEvent) => beforeInputRef.current(event);
    field?.addEventListener("beforeinput", listener);
    return () => field?.removeEventListener("beforeinput", listener);
  }, []);

  const showOriginalNow = () => flushSync(onShowOriginal);

  return (
    <div className="preview-wrap">
      <Textarea
        ref={ref}
        aria-label={uiMessage(translated ? "viewTranslated" : "previewLabel")}
        placeholder={placeholder}
        spellCheck={!translated}
        maxLength={translated ? undefined : maxLength}
        className="preview-textarea"
        value={translated ? translation : original}
        onSelect={({ currentTarget }) => {
          if (translated) return;
          selectionRef.current = {
            start: currentTarget.selectionStart,
            end: currentTarget.selectionEnd,
          };
        }}
        onChange={(event) => {
          if (!translated) onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          const { nativeEvent } = event;
          const isShortcut = isMemoShortcut(nativeEvent, shortcut);
          if (isComposingKey(nativeEvent)) {
            pressedRef.current = isShortcut && !event.repeat;
            // The composition that follows then starts in the original text.
            if (translated && !isNavigationKey(nativeEvent)) showOriginalNow();
            return;
          }
          pressedRef.current = false;
          if (isShortcut) {
            event.preventDefault();
            if (!event.repeat) runShortcut();
          } else if (event.key === "Escape" && translated) {
            // Otherwise Chrome closes the whole toolbar popup.
            event.preventDefault();
            onShowOriginal();
          }
        }}
        onKeyUp={() => {
          pressedRef.current = false;
        }}
        onCompositionStart={() => {
          if (translated) showOriginalNow();
        }}
      />
    </div>
  );
}
