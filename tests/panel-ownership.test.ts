import { afterEach, describe, expect, it, vi } from "vitest";
import { isPanelRuntimeMessage } from "../lib/messaging";
import {
  getFloatingPanelStatus,
  isFrameFullscreenInDocument,
  stopOtherPanels,
} from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  createEmptyTabPanelState,
  DEFAULT_FLOATING_PANEL_POSITION,
  isCurrentPanel,
  panelHostFrameId,
  returnPanelToPage,
  type TabPanelState,
  withPanelOwner,
} from "../lib/video/panel-state";
import type { VideoPlayer } from "../lib/video/players";

const player = (id: string, frameId: number) =>
  ({
    id,
    frameId,
    frameOrigin: "https://player.example",
  }) as unknown as VideoPlayer;

const onPage: TabPanelState = {
  ...createEmptyTabPanelState(1, 3, "https://page.example", "ko", "doc"),
  players: [player("a", 4), player("b", 9)],
  selectedPlayerId: "a",
  panelOpen: true,
};
const inFrame: TabPanelState = {
  ...onPage,
  panelInPlayerFrame: true,
  panelHandover: 5,
};

afterEach(() => vi.unstubAllGlobals());

describe("the one owner of the panel", () => {
  it("is the page, or the chosen player's frame while it is fullscreen", () => {
    expect(panelHostFrameId(onPage)).toBe(0);
    expect(panelHostFrameId(inFrame)).toBe(4);
    const payload = buildFloatingPanelPayload(
      inFrame,
      DEFAULT_FLOATING_PANEL_POSITION,
    );
    expect(payload).toMatchObject({ hostFrameId: 4, handover: 5 });
  });

  it("survives a save made from an older state", () => {
    const late = { ...onPage, targetLanguage: "ja" };
    expect(withPanelOwner(inFrame, late)).toMatchObject({
      targetLanguage: "ja",
      panelInPlayerFrame: true,
      panelHandover: 5,
    });
    // The other way round: fullscreen ended while a job was being saved.
    const ended = returnPanelToPage(inFrame);
    expect(ended).toMatchObject({
      panelInPlayerFrame: false,
      panelHandover: 6,
    });
    expect(withPanelOwner(ended, inFrame)).toMatchObject({
      panelInPlayerFrame: false,
      panelHandover: 6,
    });
    expect(withPanelOwner(null, onPage)).toBe(onPage);
  });

  it("goes back to the page when another frame's player is chosen", () => {
    const next = withPanelOwner(inFrame, { ...inFrame, selectedPlayerId: "b" });
    expect(panelHostFrameId(next)).toBe(0);
    expect(next.panelHandover).toBe(6);
    const gone = withPanelOwner(inFrame, { ...inFrame, players: [] });
    expect(gone.panelInPlayerFrame).toBe(false);
  });

  it("is the only panel whose clicks count", () => {
    const panel = { revision: 3, closedEpoch: 0, handover: 5 };
    expect(isCurrentPanel(inFrame, 4, panel)).toBe(true);
    // The covered panel of the page, and a frame left over from before.
    expect(isCurrentPanel(inFrame, 0, panel)).toBe(false);
    expect(isCurrentPanel(inFrame, 9, panel)).toBe(false);
    for (const outdated of [
      { ...panel, handover: 4 },
      { ...panel, closedEpoch: 1 },
      { ...panel, revision: 2 },
      undefined,
    ]) {
      expect(isCurrentPanel(inFrame, 4, outdated)).toBe(false);
    }
  });
});

describe("messages about the owner", () => {
  it("need well-formed numbers", () => {
    const message = {
      type: "PANEL_PLAYER_FULLSCREEN",
      active: false,
      handover: 2,
      panel: { revision: 0, closedEpoch: 0, handover: 1 },
    };
    expect(isPanelRuntimeMessage(message)).toBe(true);
    for (const patch of [
      { handover: undefined },
      { handover: -1 },
      { panel: null },
      { panel: { revision: 0, closedEpoch: 0 } },
      { panel: { revision: 0, closedEpoch: 0, handover: "1" } },
    ]) {
      expect(isPanelRuntimeMessage({ ...message, ...patch })).toBe(false);
    }
  });
});

describe("closing the other panels", () => {
  it("reaches every frame, also after one of them fails", async () => {
    const sent: unknown[][] = [];
    vi.stubGlobal("chrome", {
      tabs: {
        sendMessage: async (...args: unknown[]) => {
          sent.push(args);
          throw new Error("no receiver");
        },
      },
    });
    await stopOtherPanels(1, [0, 4], [0, 4, 9, 12, 9]);
    expect(sent).toEqual([
      [1, { type: "STOP_FRILSUB_PANEL", keepFrameIds: [0, 4] }],
      [1, { type: "STOP_FRILSUB_PANEL" }, { frameId: 9 }],
      [1, { type: "STOP_FRILSUB_PANEL" }, { frameId: 12 }],
    ]);
    expect((await getFloatingPanelStatus(1, 9)).open).toBe(false);
  });
});

describe("whether a frame fills the screen", () => {
  const frames = () => {
    const page: Record<string, unknown> = {};
    page.parent = page;
    const advert = { parent: page };
    const outer = { parent: page };
    const inner = { parent: outer };
    Object.assign(page, { 0: advert, 1: outer });
    return { page, advert, inner };
  };
  const inside = (win: object, top: object, element: object | null = null) => {
    vi.stubGlobal("window", Object.assign(win, { top }));
    vi.stubGlobal("document", { fullscreenElement: element });
    vi.stubGlobal("screen", { width: 1000, height: 800 });
  };

  it("follows the frames up to the page", () => {
    const { page, advert, inner } = frames();
    inside(inner, page);
    expect(isFrameFullscreenInDocument(1)).toBe(true);
    expect(isFrameFullscreenInDocument(0)).toBe(false);
    inside(advert, page);
    expect(isFrameFullscreenInDocument(1)).toBe(false);
    inside(advert, page, {});
    expect(isFrameFullscreenInDocument(null)).toBe(true);
  });

  it("goes by the size when the page cannot tell which frame it is", () => {
    const { page, inner } = frames();
    inside(Object.assign(inner, { innerWidth: 1000, innerHeight: 780 }), page);
    expect(isFrameFullscreenInDocument(null)).toBe(true);
    Object.assign(inner, { innerWidth: 640, innerHeight: 360 });
    expect(isFrameFullscreenInDocument(null)).toBe(false);
  });
});
