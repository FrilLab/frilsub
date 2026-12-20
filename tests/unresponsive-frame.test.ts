import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findPageMedia } from "../lib/video/players";

const ORIGIN = "https://site.example";
const media = (players: number) => ({
  documentId: "d",
  frameOrigin: ORIGIN,
  players: Array.from({ length: players }, (_, i) => ({ id: `p${i}` })),
  trackElements: [],
  nativeTracks: [],
  directVideoMedia: [],
  resources: [],
});

/** Chrome's answer for all frames comes after `allFramesMs`, if at all. */
function stubChrome(topPlayers: number, allFramesMs: number) {
  const executeScript = vi.fn(
    ({ target }: { target: { allFrames?: boolean } }) => {
      const top = { frameId: 0, result: media(topPlayers) };
      if (!target.allFrames) return Promise.resolve([top]);
      return new Promise((resolve) => {
        if (Number.isFinite(allFramesMs)) {
          setTimeout(resolve, allFramesMs, [
            top,
            { frameId: 4, result: media(1) },
          ]);
        }
      });
    },
  );
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ url: `${ORIGIN}/watch`, active: true }) },
    permissions: { contains: async () => true },
    scripting: { executeScript },
    runtime: {
      sendMessage: async () => ({
        ok: true,
        enabled: true,
        granted: true,
        allowed: true,
        origin: ORIGIN,
      }),
    },
  });
  return executeScript;
}

describe("a page with a frame that never answers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const find = async () => {
    const found = findPageMedia(1, ORIGIN);
    await vi.advanceTimersByTimeAsync(10_000);
    return (await found)?.players.map(({ frameId }) => frameId);
  };

  it("goes on with the player of the page itself", async () => {
    stubChrome(1, Number.POSITIVE_INFINITY);
    expect(await find()).toEqual([0]);
  });

  it("gives a slow frame more time when the page has no player", async () => {
    stubChrome(0, 4_000);
    expect(await find()).toEqual([4]);
  });

  it("does not ask twice when every frame answers", async () => {
    const executeScript = stubChrome(1, 10);
    expect(await find()).toEqual([0, 4]);
    expect(executeScript).toHaveBeenCalledTimes(1);
  });
});
