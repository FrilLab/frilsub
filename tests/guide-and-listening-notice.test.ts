import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuideView } from "../components/guide-view";
import { StartAction } from "../components/start-action";
import { SubtitleToolbar } from "../components/subtitle-toolbar";
import {
  saveListeningNoticeAccepted,
  wasListeningNoticeAccepted,
} from "../lib/listening-notice";

const local = new Map<string, unknown>();

beforeEach(() => {
  local.clear();
  vi.stubGlobal("chrome", {
    i18n: { getUILanguage: () => "en", getMessage: (key: string) => key },
    storage: {
      local: {
        get: async (key: string) =>
          Object.fromEntries(
            [key].flatMap((k) => (local.has(k) ? [[k, local.get(k)]] : [])),
          ),
        set: async (patch: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(patch)) local.set(k, v);
        },
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const toolbar = (onClear?: () => void) =>
  renderToStaticMarkup(
    createElement(SubtitleToolbar, {
      view: "original",
      onChangeView: () => undefined,
      hasTranslation: false,
      sourceLanguage: "en",
      detectedSourceLanguage: "",
      targetLanguage: "ko",
      onChangeSourceLanguage: () => undefined,
      onChangeTargetLanguage: () => undefined,
      translating: false,
      canCopy: true,
      onCopy: () => undefined,
      ...(onClear ? { onClear } : {}),
      canExport: true,
      canExportTimed: false,
      onExport: () => undefined,
      hasTimedCues: false,
      editorMode: "text",
      onToggleEditorMode: () => undefined,
      isEdited: false,
      onRevertEdits: () => undefined,
    }),
  );
const labels = (html: string) =>
  [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);

describe("guide and listening notice", () => {
  it("remembers that the listening notice was accepted", async () => {
    expect(await wasListeningNoticeAccepted()).toBe(false);
    await saveListeningNoticeAccepted();
    expect(await wasListeningNoticeAccepted()).toBe(true);
  });

  it("explains the four features on one screen", () => {
    const html = renderToStaticMarkup(
      createElement(GuideView, { onClose: () => undefined }),
    );
    expect(html.match(/<li/g)).toHaveLength(4);
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("keeps the listening notice in the start button's tooltip", () => {
    const html = renderToStaticMarkup(
      createElement(StartAction, {
        action: "Generate subtitles",
        notice: "May listen to this tab",
        describedBy: "start-disclosure",
        disabled: false,
        active: false,
        onAction: () => undefined,
      }),
    );
    expect(html).toContain(
      'title="Generate subtitles\nMay listen to this tab"',
    );
    expect(html).toContain('aria-describedby="start-disclosure"');
  });
});

describe("end of the toolbar", () => {
  it("has download, clear and copy in this order for the text editor", () => {
    expect(labels(toolbar(() => undefined)).slice(-3)).toEqual([
      "exportSubtitles",
      "memoClear",
      "copy",
    ]);
  });

  it("offers no clearing for the subtitles of a video", () => {
    expect(labels(toolbar())).not.toContain("memoClear");
  });
});
