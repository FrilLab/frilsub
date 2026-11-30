import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_MEMO_LENGTH,
  editedTextExport,
  getSessionMemo,
  saveSessionMemo,
} from "../lib/editor";

const session = new Map<string, unknown>();

beforeEach(() => {
  session.clear();
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: session.get(key) })),
        set: vi.fn(async (data: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(data))
            session.set(key, value);
        }),
        remove: vi.fn(async (key: string) => {
          session.delete(key);
        }),
      },
    },
  });
});

describe("editable text workspace", () => {
  it("keeps only manually entered memo text in session storage", async () => {
    expect(await getSessionMemo()).toBe("");
    await saveSessionMemo("메모\nHello");
    expect(await getSessionMemo()).toBe("메모\nHello");
    session.set("tab:1", []);
    session.delete("tab:1");
    expect(await getSessionMemo()).toBe("메모\nHello");
    await saveSessionMemo("");
    expect(await getSessionMemo()).toBe("");
  });

  it("bounds session memo size", async () => {
    await expect(
      saveSessionMemo("x".repeat(MAX_MEMO_LENGTH + 1)),
    ).rejects.toThrow("memoTooLarge");
    expect(await getSessionMemo()).toBe("");
  });

  it("exports only the selected subtitle's exact edited text", () => {
    const draft = { id: "a", text: "edited\ntext", filename: "track.vtt" };
    expect(editedTextExport(draft, "a")).toEqual({
      text: "edited\ntext",
      filename: "track.txt",
    });
    expect(editedTextExport(draft, "b")).toBeNull();
    expect(editedTextExport(null, "a")).toBeNull();
    expect(editedTextExport({ ...draft, text: "" }, "a")?.text).toBe("");
  });
});
