import { afterEach, describe, expect, it, vi } from "vitest";
import { createDerivedTimedTrack } from "../lib/subtitles/serializer";
import {
  captionsAfterPress,
  pressCaptionButtonInDocument,
  reachesFarEnough,
  releaseCaptionButtonInDocument,
} from "../lib/video/caption-button";
import type { SubtitleEntry } from "../types/subtitle";

const ORIGIN = "https://watch.example";

/** Just enough of an element for the functions that run in the page. */
class FakeElement {
  parentElement: FakeElement | null = null;
  shadowRoot = null;
  isConnected = true;
  clicks = 0;
  constructor(
    readonly localName: string,
    readonly attributes: Record<string, string> = {},
    readonly children: FakeElement[] = [],
    readonly shown = true,
  ) {
    for (const child of children) child.parentElement = this;
  }
  get id() {
    return this.attributes.id ?? "";
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  hasAttribute(name: string) {
    return name in this.attributes;
  }
  getRootNode() {
    return {};
  }
  getClientRects() {
    return this.shown ? [{}] : [];
  }
  closest(): FakeElement | null {
    for (let at: FakeElement | null = this; at; at = at.parentElement) {
      if (at.localName === "form" || at.attributes.href) return at;
    }
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return this.children.flatMap((child) => [
      child,
      ...child.querySelectorAll(),
    ]);
  }
  click() {
    this.clicks += 1;
    for (const name of ["aria-pressed", "aria-checked"]) {
      const state = this.attributes[name];
      if (state) this.attributes[name] = String(state === "false");
    }
  }
}
const button = (attributes: Record<string, string>, shown = true) =>
  new FakeElement("button", attributes, [], shown);

/** A page with one player that has these controls, and what lies around it. */
function press(controls: FakeElement[], around: FakeElement[] = []) {
  const video = new FakeElement("video");
  const player = new FakeElement("div", {}, [
    new FakeElement("div", {}, [video]),
    new FakeElement("div", {}, controls),
  ]);
  const body = new FakeElement("body", {}, [player, ...around]);
  const html = new FakeElement("html", {}, [body]);
  vi.stubGlobal("location", { origin: ORIGIN });
  vi.stubGlobal("document", { documentElement: html });
  vi.stubGlobal("__frilsubPlayers", {
    elements: new Map([["doc:1", { deref: () => video }]]),
  });
  return pressCaptionButtonInDocument(ORIGIN, "doc:1");
}

afterEach(() => vi.unstubAllGlobals());

describe("caption button of a player", () => {
  it.each([
    { "aria-label": "Subtitles/closed captions (c)", "aria-pressed": "false" },
    { "aria-label": "자막(c)", "aria-pressed": "false" },
    { title: "字幕", "aria-checked": "false" },
    { class: "player-icon icon-cc", "aria-pressed": "false" },
    { "data-plyr": "captions", "aria-pressed": "false" },
  ])("is pressed and later released: %o", (attributes) => {
    const captions = button({ ...attributes });
    const mute = button({ "aria-label": "Mute", "aria-pressed": "false" });
    expect(press([mute, captions])).toBe(true);
    expect([mute.clicks, captions.clicks]).toEqual([0, 1]);
    releaseCaptionButtonInDocument(ORIGIN);
    expect(captions.clicks).toBe(2);
    releaseCaptionButtonInDocument(ORIGIN);
    expect(captions.clicks).toBe(2);
  });

  it("is not released when someone turned the captions off meanwhile", () => {
    const captions = button({ title: "Captions", "aria-pressed": "false" });
    press([captions]);
    captions.click();
    releaseCaptionButtonInDocument(ORIGIN);
    expect(captions.clicks).toBe(2);
  });

  it.each([
    ["already on", { title: "Captions", "aria-pressed": "true" }],
    ["does not tell its state", { title: "Captions" }],
    [
      "opens a menu",
      { title: "Captions", "aria-pressed": "false", "aria-haspopup": "true" },
    ],
    ["has settings", { title: "Caption settings", "aria-pressed": "false" }],
    [
      "unavailable",
      { title: "자막을 사용할 수 없음", "aria-pressed": "false" },
    ],
    ["another word", { title: "Account", "aria-pressed": "false" }],
    ["disabled", { title: "CC", "aria-pressed": "false", disabled: "" }],
    ["a link", { title: "CC", "aria-pressed": "false", href: "/captions" }],
  ])("is left alone: %s", (_, attributes) => {
    const control = button(attributes as Record<string, string>);
    expect(press([control])).toBe(false);
    expect(control.clicks).toBe(0);
  });

  it("is left alone when hidden, not the only one, or of another video", () => {
    const off = { title: "Captions", "aria-pressed": "false" };
    expect(press([button({ ...off }, false)])).toBe(false);
    expect(press([button({ ...off }), button({ ...off })])).toBe(false);
    const other = button({ ...off });
    expect(press([], [new FakeElement("video"), other])).toBe(false);
    expect(other.clicks).toBe(0);
  });
});

describe("file requested by the caption button", () => {
  const player = { frameId: 0, pageOrigin: ORIGIN };
  const entry = (name: string, rest: Partial<SubtitleEntry> = {}) =>
    ({
      id: name,
      url: `${ORIGIN}/${name}`,
      name,
      format: "vtt",
      contentType: "text/vtt",
      detectedAt: 1,
      pageOrigin: ORIGIN,
      frameId: 0,
      sourceKind: "network",
      ...rest,
    }) satisfies SubtitleEntry;

  it("is the one new file of the player's frame", () => {
    const old = entry("old.vtt");
    const known = new Set([old.url]);
    const fresh = entry("new.vtt");
    expect(captionsAfterPress([old, fresh], known, player)).toBe(fresh);
    expect(captionsAfterPress([old], known, player)).toBeNull();
    const elsewhere = entry("ad.vtt", { frameId: 4 });
    expect(captionsAfterPress([elsewhere], known, player)).toBeNull();
  });

  it("is not guessed among several, which may be parts of a stream", () => {
    const parts = [entry("part1.vtt"), entry("part2.vtt")];
    expect(captionsAfterPress(parts, new Set(), player)).toBeNull();
  });

  it("is refused when it covers only the beginning", () => {
    const made = createDerivedTimedTrack({
      id: "t",
      origin: "generated",
      cues: [{ id: "c", startMs: 0, endMs: 10_000, text: "Hello" }],
    });
    if (!made.ok) throw new Error(made.error);
    expect(reachesFarEnough(made.track, 600_000)).toBe(false);
    expect(reachesFarEnough(made.track, 20_000)).toBe(true);
    expect(reachesFarEnough(made.track, null)).toBe(true);
  });
});
