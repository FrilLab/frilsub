import { describe, expect, it } from "vitest";
import {
  createMemoTranslations,
  insertIntoMemo,
  isComposingKey,
  isMemoShortcut,
  isNavigationKey,
  type MemoKey,
  memoShortcutKeys,
  memoToggleHint,
} from "../lib/memo-editor";

const key = (patch: Partial<MemoKey> = {}): MemoKey => ({
  key: "Enter",
  code: "Enter",
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...patch,
});

describe("manual editor shortcut", () => {
  it("is Shift + Enter by default, and leaves Enter to the line break", () => {
    expect(isMemoShortcut(key({ shiftKey: true }), "shift-enter")).toBe(true);
    expect(isMemoShortcut(key(), "shift-enter")).toBe(false);
    expect(
      isMemoShortcut(
        key({ shiftKey: true, key: "a", code: "KeyA" }),
        "shift-enter",
      ),
    ).toBe(false);
  });

  it("follows the setting", () => {
    expect(isMemoShortcut(key(), "enter")).toBe(true);
    expect(isMemoShortcut(key({ shiftKey: true }), "enter")).toBe(false);
    expect(isMemoShortcut(key({ metaKey: true }), "mod-enter")).toBe(true);
    expect(isMemoShortcut(key({ ctrlKey: true }), "mod-enter")).toBe(true);
    expect(isMemoShortcut(key({ shiftKey: true }), "mod-enter")).toBe(false);
    expect(isMemoShortcut(key({ shiftKey: true }), "off")).toBe(false);
    expect(memoShortcutKeys("mod-enter", true).translate).toBe("⌘ + Enter");
    expect(memoShortcutKeys("mod-enter", false).translate).toBe("Ctrl + Enter");
    expect(memoShortcutKeys("enter").newLine).toBe("Shift + Enter");
  });

  it("knows the keys an input method holds", () => {
    expect(isComposingKey({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 13 })).toBe(false);
    // Reported as `Process`, the physical key still tells.
    expect(
      isMemoShortcut(key({ key: "Process", shiftKey: true }), "shift-enter"),
    ).toBe(true);
    expect(isNavigationKey(key({ key: "Process", code: "ShiftLeft" }))).toBe(
      true,
    );
    expect(
      isNavigationKey(key({ key: "Process", code: "KeyC", metaKey: true })),
    ).toBe(true);
    expect(isNavigationKey(key({ key: "Process", code: "KeyG" }))).toBe(false);
  });

  it("is named in the tooltip of the icon", () => {
    const text = { translate: "번역", original: "원문", newLine: "줄바꿈" };
    expect(memoToggleHint("original", "shift-enter", text)).toBe(
      "번역 · Shift + Enter\n줄바꿈 · Enter",
    );
    expect(memoToggleHint("translated", "shift-enter", text)).toBe(
      "원문 · Shift + Enter",
    );
    expect(memoToggleHint("original", "off", text)).toBe("번역");
  });
});

describe("input while the translation is shown", () => {
  it("goes into the original at the last position, or at its end", () => {
    expect(insertIntoMemo("안녕 세계", { start: 2, end: 2 }, "!", 100)).toEqual(
      { text: "안녕! 세계", caret: 3 },
    );
    expect(insertIntoMemo("Hello", null, "!", 100)).toEqual({
      text: "Hello!",
      caret: 6,
    });
    expect(
      insertIntoMemo("Hello", { start: 0, end: 5 }, "a\r\nb", 100),
    ).toEqual({ text: "a\nb", caret: 3 });
  });

  it("never cuts the original to make room", () => {
    expect(insertIntoMemo("abcd", { start: 2, end: 2 }, "XYZ", 5)).toEqual({
      text: "abXcd",
      caret: 3,
    });
    expect(insertIntoMemo("ab", { start: 9, end: 12 }, "c", 5)).toEqual({
      text: "abc",
      caret: 3,
    });
  });
});

describe("translations of the manual text", () => {
  it("are reused for the same text and pair only", () => {
    const cache = createMemoTranslations(2);
    const first = cache.keyOf("Hi", "en", "ko");
    cache.set(first, { text: "안녕", sourceLanguage: "en" });
    expect(cache.get(cache.keyOf("Hi", "en", "ko"))?.text).toBe("안녕");
    for (const other of [
      ["Hi!", "en", "ko"],
      ["Hi", "", "ko"],
      ["Hi", "en", "ja"],
    ] as const) {
      expect(
        cache.get(cache.keyOf(other[0], other[1], other[2])),
      ).toBeUndefined();
    }
    cache.set("b", { text: "b", sourceLanguage: "en" });
    cache.set("c", { text: "c", sourceLanguage: "en" });
    expect(cache.get(first)).toBeUndefined();
  });
});
