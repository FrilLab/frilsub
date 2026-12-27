import type { PanelClock, SubtitleTrack } from "../../types/subtitle";
import { hasHostAccess, webOrigin } from "../permissions";
import { normalizeSubtitlePresentationText } from "../subtitles/parser";
import type {
  FloatingPanelPosition,
  PanelGenerationStatus,
  PanelTranslationStatus,
  SubtitleViewMode,
} from "./panel-state";
import { assertPlayerAccess, type VideoPlayer } from "./players";

export interface OverlayCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface FloatingPanelLanguageOption {
  readonly code: string;
  readonly label: string;
  /** Code shown while the list is closed. */
  readonly short?: string;
}

export type PanelEmptyHintKind =
  "detection_off" | "can_generate" | "unsupported_stream" | "no_subtitles";

/** Something the panel can show, or make subtitles from. */
export interface PanelSource {
  readonly kind: "subtitle" | "generated" | "media";
  readonly id: string;
  readonly label: string;
}

export interface FloatingPanelLabels {
  readonly dragHandle: string;
  readonly resizeHandle: string;
  readonly originalTab: string;
  readonly translationTab: string;
  readonly translate: string;
  readonly translating: string;
  readonly close: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly autoLanguage: string;
  readonly videoPlayer: string;
  readonly hintDetectionOff: string;
  readonly hintNoSubtitles: string;
  readonly notTranslatedYet: string;
  readonly untimedSubtitlesHint: string;
  readonly generatingSubtitles: string;
  readonly chooseSource: string;
  readonly resume: string;
  readonly openPopup: string;
  readonly generate: string;
  /** What a start may do, said by the button that starts. */
  readonly generateNotice: string;
}

export interface FloatingPanelPayload {
  readonly origin: string;
  /** Frame of the chosen player. */
  readonly frameId: number;
  readonly frameOrigin: string;
  /**
   * Frame that shows the panel: the page itself, so that the panel can be
   * moved anywhere, or the player's frame while that player is fullscreen.
   */
  readonly hostFrameId: number;
  /** Grows whenever another frame takes over, so older news is told apart. */
  readonly handover: number;
  readonly tabRevision: number;
  readonly panelClosedEpoch: number;
  readonly playerId: string | null;
  readonly players: readonly (Pick<
    VideoPlayer,
    "id" | "width" | "height" | "duration" | "frameId" | "frameOrigin"
  > & { readonly detail?: string })[];
  readonly showPlayerSelector?: boolean;
  readonly view: SubtitleViewMode;
  /** The user picked this view, so nothing but another click changes it. */
  readonly viewChosen?: boolean;
  readonly originalCues: readonly OverlayCue[];
  readonly translatedCues: readonly OverlayCue[];
  readonly hasOriginalTrack: boolean;
  readonly hasOriginalTiming: boolean;
  readonly hasTranslatedTrack: boolean;
  /** Some cues are still without a translation. */
  readonly translationIncomplete?: boolean;
  /** The subtitles are already in the viewer's language. */
  readonly sameLanguage?: boolean;
  readonly canGenerateAudio?: boolean;
  readonly primaryActionKind?: "translate" | "generate" | "none";
  /** The shown subtitles are unfinished and the rest can be made. */
  readonly canResume?: boolean;
  readonly canOpenPopup?: boolean;
  /** Listening to a broadcast ended and needs another click to go on. */
  readonly listensAgain?: boolean;
  readonly sources?: readonly PanelSource[];
  readonly selectedSourceId?: string | null;
  /** A model download the job waits for. */
  readonly consent?: {
    readonly label: string;
    /** Shown next to the button, where it is known. */
    readonly size?: string;
    /** Shown while there is no subtitle yet that could be read meanwhile. */
    readonly text?: string;
  };
  readonly emptyHintKind: PanelEmptyHintKind;
  readonly trackLabel: string;
  readonly sourceLanguage: string;
  readonly detectedSourceLanguage: string;
  readonly targetLanguage: string;
  readonly languageOptions: readonly FloatingPanelLanguageOption[];
  readonly translationStatus: PanelTranslationStatus;
  readonly generationStatus: PanelGenerationStatus;
  readonly errorMessage?: string;
  /**
   * Media time recognized so far. Present while subtitles are being made, so
   * that a gap reads as "not yet" and not as silence.
   */
  readonly processedRanges?: readonly (readonly [number, number])[];
  /** Present while the tab is being heard; length of the heard media. */
  readonly listeningDurationMs?: number;
  readonly noticeMessage?: string;
  readonly position: FloatingPanelPosition;
  readonly labels: FloatingPanelLabels;
}

export function isGeneratedSubtitleTrack(
  track: SubtitleTrack | undefined,
): boolean {
  return Boolean(track && (track.origin === "generated" || track.generated));
}

export function overlayTrackLabel(
  track: SubtitleTrack,
  secondary?: SubtitleTrack,
): string {
  const generated = track.generated ?? secondary?.generated;
  if (
    !generated &&
    !isGeneratedSubtitleTrack(track) &&
    !isGeneratedSubtitleTrack(secondary)
  ) {
    return "FrilSub";
  }
  if (generated?.timingProvenance === "approximate") {
    return "FrilSub (Generated · Approx.)";
  }
  return "FrilSub (Generated)";
}

export function buildOverlayCues(
  track: SubtitleTrack,
  secondary?: SubtitleTrack,
): OverlayCue[] | null {
  if (
    track.timing !== "timed" ||
    track.generated?.timingProvenance === "unavailable" ||
    secondary?.generated?.timingProvenance === "unavailable" ||
    !track.cues.length ||
    track.cues.length > 10_000
  )
    return null;
  if (
    secondary &&
    (secondary.timing !== "timed" ||
      secondary.cues.length !== track.cues.length)
  )
    return null;
  const cues: OverlayCue[] = [];
  let total = 0;
  for (const [index, cue] of track.cues.entries()) {
    const other =
      secondary?.timing === "timed" ? secondary.cues[index] : undefined;
    if (
      secondary &&
      (!other ||
        other.id !== cue.id ||
        other.startMs !== cue.startMs ||
        other.endMs !== cue.endMs)
    )
      return null;
    if (
      !Number.isSafeInteger(cue.startMs) ||
      cue.startMs < 0 ||
      cue.endMs === null ||
      !Number.isSafeInteger(cue.endMs) ||
      cue.endMs <= cue.startMs
    )
      continue; // One cue without a usable range must not hide the others.
    const cleanPrimary = normalizeSubtitlePresentationText(cue.text);
    const cleanOther = other
      ? normalizeSubtitlePresentationText(other.text)
      : undefined;
    const text =
      cleanOther !== undefined
        ? [cleanPrimary, cleanOther].filter(Boolean).join("\n")
        : cleanPrimary;
    total += text.length;
    if (total > 2 * 1024 * 1024) return null;
    if (text.trim())
      cues.push({ startMs: cue.startMs, endMs: cue.endMs, text });
  }
  return cues.length ? cues : null;
}

/**
 * Pure O(log N) cue lookup helper for sorted cues, with overlap support.
 * Finds the upper bound of `cue.startMs <= timeMs` via binary search and walks
 * backward only across potentially overlapping cues instead of scanning all cues.
 */
export function findActiveCueText(
  cues: readonly OverlayCue[],
  timeMs: number,
  maxCueDurationMs?: number,
): string {
  const len = cues.length;
  if (!len || !Number.isFinite(timeMs) || timeMs < 0) return "";
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = cues[mid];
    if (item && item.startMs <= timeMs) lo = mid + 1;
    else hi = mid;
  }
  const upper = lo;
  if (upper === 0) return "";

  const active: string[] = [];
  const lookbackFloor =
    maxCueDurationMs !== undefined ? timeMs - maxCueDurationMs : -1;
  for (let i = upper - 1; i >= 0; i -= 1) {
    const cue = cues[i];
    if (!cue) continue;
    if (lookbackFloor >= 0 && cue.startMs < lookbackFloor) break;
    if (cue.startMs <= timeMs && timeMs < cue.endMs) {
      active.push(cue.text);
    } else if (
      lookbackFloor < 0 &&
      cue.endMs <= timeMs &&
      active.length === 0
    ) {
      // Without a known max duration bound, check a small overlap window before stopping.
      if (upper - i > 8) break;
    }
  }
  if (active.length <= 1) return active[0] ?? "";
  active.reverse();
  return active.join("\n");
}

/**
 * Pure helper to clamp floating panel pixel coordinates within the visible
 * viewport with a safe margin.
 */
export function clampPanelCoordinates(params: {
  readonly left: number;
  readonly top: number;
  readonly panelWidth: number;
  readonly panelHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly margin?: number;
}): {
  readonly left: number;
  readonly top: number;
  readonly xRatio: number;
  readonly yRatio: number;
} {
  const margin = params.margin ?? 8;
  const maxLeft = Math.max(
    margin,
    params.viewportWidth - params.panelWidth - margin,
  );
  const maxTop = Math.max(
    margin,
    params.viewportHeight - params.panelHeight - margin,
  );
  const left = Math.min(maxLeft, Math.max(margin, Math.round(params.left)));
  const top = Math.min(maxTop, Math.max(margin, Math.round(params.top)));
  const availW = Math.max(1, maxLeft - margin);
  const availH = Math.max(1, maxTop - margin);
  return {
    left,
    top,
    xRatio: Math.min(1, Math.max(0, (left - margin) / availW)),
    yRatio: Math.min(1, Math.max(0, (top - margin) / availH)),
  };
}

/**
 * Sends the clock of one player in this frame to the panel shown on the page
 * itself, which cannot see the player. Serialized by Chrome, so it must stay
 * self-contained. `null` stops it. It sends neither addresses nor subtitles,
 * and stops by itself once nobody needs the clock.
 */
export function reportPanelClockInDocument(playerId: string | null): boolean {
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: {
      elements: Map<string, WeakRef<HTMLMediaElement>>;
    };
    __frilsubPanelClock?: {
      playerId: string;
      media: HTMLMediaElement;
      stop: () => void;
      send: (event: string) => void;
    };
  };
  const media = playerId
    ? scope.__frilsubPlayers?.elements.get(playerId)?.deref()
    : undefined;
  const earlier = scope.__frilsubPanelClock;
  if (earlier && earlier.playerId === playerId && earlier.media === media) {
    // A new panel asks: it needs to know where the player is now.
    earlier.send("check");
    return true;
  }
  earlier?.stop();
  if (!playerId) return true;
  if (!media) return false;

  const events = [
    "timeupdate",
    "seeking",
    "seeked",
    "play",
    "playing",
    "pause",
    "waiting",
    "ratechange",
    "durationchange",
    "loadedmetadata",
    "loadeddata",
    "loadstart",
    "emptied",
    "ended",
  ];
  let stopped = false;
  // Tells a new source from the old one without revealing its address.
  let lastSource = media.currentSrc;
  let source = lastSource ? 1 : 0;
  let connected = media.isConnected;
  /** Since when the service worker, which Chrome may restart, is silent. */
  let silentSince: number | null = null;
  const send = (event: string) => {
    if (stopped) return;
    // The extension was updated or removed: nobody will ever answer.
    if (!chrome.runtime?.sendMessage) {
      stop();
      return;
    }
    const current = media.currentSrc;
    if (current && current !== lastSource) {
      lastSource = current;
      source += 1;
    }
    const duration = media.duration;
    void chrome.runtime
      .sendMessage({
        type: "PANEL_CLOCK",
        playerId,
        event,
        clock: {
          at: Date.now(),
          timeMs: Math.max(0, media.currentTime * 1000) || 0,
          durationMs:
            Number.isFinite(duration) && duration > 0 ? duration * 1000 : null,
          live: duration === Number.POSITIVE_INFINITY,
          paused: media.paused,
          ended: media.ended,
          advancing:
            !media.paused &&
            !media.ended &&
            !media.seeking &&
            media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
          rate: Math.min(16, Math.max(0, media.playbackRate)),
          source: current ? source : 0,
          connected: media.isConnected,
        },
      })
      .then(
        (reply: { ok?: boolean } | undefined) => {
          silentSince = null;
          if (reply?.ok !== true) stop();
        },
        () => {
          silentSince ??= Date.now();
          if (Date.now() - silentSince > 10_000) stop();
        },
      );
  };
  const listeners = events.map((event) => {
    const listener = () => send(event);
    media.addEventListener(event, listener);
    return [event, listener] as const;
  });
  // Removing the player fires no media event.
  const check = window.setInterval(() => {
    if (media.isConnected !== connected) {
      connected = media.isConnected;
      send("check");
    }
  }, 1_000);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(check);
    for (const [event, listener] of listeners) {
      media.removeEventListener(event, listener);
    }
    if (scope.__frilsubPanelClock?.stop === stop) {
      delete scope.__frilsubPanelClock;
    }
  };
  scope.__frilsubPanelClock = { playerId, media, stop, send };
  send("check");
  return true;
}

/**
 * Whether this frame is the one that fills the screen, or lies within it.
 * `fullscreenIndex` is the place of the fullscreen frame among the page's
 * frames. Serialized by Chrome, so it must stay self-contained.
 */
export function isFrameFullscreenInDocument(
  fullscreenIndex: number | null,
): boolean {
  if (document.fullscreenElement) return true;
  const page = window.top;
  if (!page || page === window) return false;
  // The page may have made the frame fullscreen itself; nothing in here says so.
  if (fullscreenIndex === null) {
    // A frame in a shadow tree has no place among the page's frames.
    return (
      Math.abs(window.innerWidth - screen.width) <= 2 &&
      window.innerHeight >= screen.height * 0.9
    );
  }
  let frame: Window = window;
  while (frame.parent !== page) frame = frame.parent;
  return page[fullscreenIndex] === frame;
}

interface FloatingPanelController {
  readonly stop: (notifyUserClose?: boolean) => void;
  readonly update: (nextPayload: FloatingPanelPayload) => boolean;
  readonly getStatus: () => {
    open: true;
    playerId: string | null;
    view: SubtitleViewMode;
    tabRevision: number;
    panelClosedEpoch: number;
    hostFrameId: number;
  };
}

/**
 * Serialized and executed by `chrome.scripting.executeScript` in the isolated
 * world of the selected authorized video frame. Must remain 100% self-contained
 * (no outer module closures).
 *
 * Uses Shadow DOM + Constructable Stylesheets (`adoptedStyleSheets`) so styles
 * remain completely isolated even on websites with restrictive `style-src` CSP,
 * performs O(log N) cue lookups with DOM-diffing (zero redundant DOM writes per
 * animation frame), never silently falls back to an unrelated video when the
 * bound player disappears, and provides automatic native `TextTrack` (`VTTCue`)
 * fallback when `<video>` enters native fullscreen.
 */
export function mountFloatingSubtitlePanel(
  initialPayload: FloatingPanelPayload,
): boolean {
  // The page itself shows the panel, unless the player's frame is fullscreen.
  const hostOrigin = (next: FloatingPanelPayload) =>
    next.hostFrameId === next.frameId ? next.frameOrigin : next.origin;
  if (location.origin !== hostOrigin(initialPayload)) return false;

  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: {
      elements: Map<string, WeakRef<HTMLMediaElement>>;
    };
    __frilsubFloatingPanel?: FloatingPanelController;
    __frilsubNativeTracks?: WeakMap<HTMLMediaElement, Map<string, TextTrack>>;
  };

  if (scope.__frilsubFloatingPanel) {
    return scope.__frilsubFloatingPanel.update(initialPayload);
  }

  const HOST_ATTR = "data-frilsub-floating-panel";
  /** Sent to the panel of an earlier FrilSub, which no message reaches. */
  const RETIRE_EVENT = "frilsub-panel-retire";
  const isExtensionAlive = () => {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  };
  /** Says which panel is speaking, so that an outdated one is not obeyed. */
  const send = async (message: Record<string, unknown>): Promise<unknown> =>
    chrome.runtime.sendMessage({
      ...message,
      panel: {
        revision: payload.tabRevision,
        closedEpoch: payload.panelClosedEpoch,
        handover: payload.handover,
      },
    });
  const MARGIN = 8;
  const KEYBOARD_STEP = 16;
  const KEYBOARD_STEP_LARGE = 48;
  const MIN_W = 280;
  const MAX_W = 1600;
  const DEFAULT_W = 420;
  const MIN_H = 94;
  const MAX_H = 900;
  const MIN_FONT = 12;
  const MAX_FONT = 96;
  const DEFAULT_FONT = 16;

  // Keep aligned with computeResponsiveFontSize; this mount function is
  // serialized by chrome.scripting.executeScript and must stay self-contained.
  const computeFontSize = (w: number, h: number | undefined): number => {
    const clampedW = Math.min(MAX_W, Math.max(MIN_W, w));
    let base = DEFAULT_FONT * (clampedW / DEFAULT_W);
    if (typeof h === "number" && Number.isFinite(h) && h > 0) {
      const clampedH = Math.min(MAX_H, Math.max(MIN_H, h));
      const toolbarHeight = clampedW < 400 ? 60 : 33;
      const availableBodyHeight = Math.max(0, clampedH - toolbarHeight - 26);
      const maxFitForHeight = availableBodyHeight / (2 * 1.45);
      if (base > maxFitForHeight) base = Math.floor(maxFitForHeight);
    }
    return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(base)));
  };

  let payload: FloatingPanelPayload = initialPayload;
  let inlineNotice: string | null = null;
  let rafId: number | null = null;
  let boundVideo: HTMLMediaElement | null = null;
  let boundVideoSrc = "";
  /** The player is in a frame, so only its clock reaches this panel. */
  const isRemote = () => payload.hostFrameId !== payload.frameId;
  /** Longest the clock goes on without news from the player. */
  const MAX_REMOTE_DRIFT_MS = 1_500;
  /** Stands in for a player in another frame, driven by its reported clock. */
  const createRemotePlayer = (playerId: string) => {
    const target = new EventTarget();
    let clock: PanelClock | null = null;
    /** When the clock was read, so a slow delivery does not turn it back. */
    let readAt = 0;
    let receivedAt = 0;
    const source = () =>
      clock && clock.source > 0 ? `frilsub-source:${clock.source}` : "";
    const media = {
      get currentTime() {
        if (!clock) return 0;
        const sinceMs = clock.advancing
          ? Math.min(MAX_REMOTE_DRIFT_MS, performance.now() - readAt)
          : 0;
        return (clock.timeMs + sinceMs * clock.rate) / 1000;
      },
      get duration() {
        if (!clock) return Number.NaN;
        if (clock.live) return Number.POSITIVE_INFINITY;
        return clock.durationMs === null ? Number.NaN : clock.durationMs / 1000;
      },
      get playbackRate() {
        return clock?.rate ?? 1;
      },
      get paused() {
        return clock?.paused ?? true;
      },
      get ended() {
        return clock?.ended ?? false;
      },
      get currentSrc() {
        return source();
      },
      get src() {
        return source();
      },
      get isConnected() {
        return clock?.connected ?? true;
      },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    const element = media as unknown as HTMLMediaElement;
    return {
      playerId,
      media: element,
      /** A playing player reports several times a second. */
      isQuiet: () => !clock || performance.now() - receivedAt > 5_000,
      receive(event: string, next: PanelClock) {
        // Overtaken on the way by a newer report.
        if (clock?.at && next.at && next.at < clock.at) return;
        const first = clock === null;
        const wasConnected = clock?.connected ?? true;
        clock = next;
        receivedAt = performance.now();
        const deliveryMs = next.at ? Date.now() - next.at : 0;
        readAt =
          receivedAt - Math.min(MAX_REMOTE_DRIFT_MS, Math.max(0, deliveryMs));
        // Its source is known only now; that is no replacement.
        if (first && boundVideo === element && !boundVideoSrc) {
          boundVideoSrc = source();
        }
        target.dispatchEvent(
          new Event(event === "check" ? "timeupdate" : event),
        );
        if (wasConnected && !next.connected) checkVideoIsThere();
      },
    };
  };
  let remote: ReturnType<typeof createRemotePlayer> | null = null;
  /** When the clock of the remote player was last asked for. */
  let watchedAt = 0;
  /**
   * Whether the player's frame shows the panel while it is fullscreen. This
   * panel is covered then and stays hidden, and comes back only once the
   * service worker has confirmed that the other one is gone.
   */
  let handover: "none" | "asked" | "done" | "refused" | "returning" = "none";
  /** A panel may exist in the frame, whatever became of the answer. */
  let mayHaveFramePanel = false;
  let handoverId = initialPayload.handover;
  let handoverTries = 0;
  let handoverTimer: number | undefined;
  /** This panel is the one inside the frame, and has seen it fullscreen. */
  let wasFrameFullscreen = false;
  let nativeTrackActive = false;
  let nativeTrack: TextTrack | null = null;
  const nativeCueMap = new Map<string, VTTCue>();
  /** The frame's panel hides itself; this only covers a silent worker. */
  const HANDOVER_TIMEOUT_MS = 2_000;
  let posXRatio = Math.min(1, Math.max(0, payload.position.xRatio));
  let posYRatio = Math.min(1, Math.max(0, payload.position.yRatio));
  let panelWidth =
    typeof payload.position.width === "number" &&
    Number.isFinite(payload.position.width)
      ? Math.min(MAX_W, Math.max(MIN_W, Math.round(payload.position.width)))
      : DEFAULT_W;
  let panelHeight: number | undefined =
    typeof payload.position.height === "number" &&
    Number.isFinite(payload.position.height) &&
    payload.position.height > 0
      ? Math.min(MAX_H, Math.max(MIN_H, Math.round(payload.position.height)))
      : undefined;
  let panelFontSize = computeFontSize(panelWidth, panelHeight);
  const restoreSavedLayout = () => {
    const { xRatio, yRatio, width, height } = payload.position;
    posXRatio = Math.min(1, Math.max(0, xRatio));
    posYRatio = Math.min(1, Math.max(0, yRatio));
    panelWidth = Math.min(
      MAX_W,
      Math.max(MIN_W, Math.round(width ?? DEFAULT_W)),
    );
    panelHeight = height
      ? Math.min(MAX_H, Math.max(MIN_H, Math.round(height)))
      : undefined;
  };
  let destroyed = false;

  // Performance caches: avoid redundant DOM mutations & full-array scans per frame.
  let maxOriginalDurMs = 0;
  let maxTranslatedDurMs = 0;
  let lastRenderedSubtitle = "\u0000";
  let lastRenderedStatus = "\u0000";
  /** The media file the user chose to make subtitles from. */
  let chosenMediaId = "";

  const recomputeMaxCueDurations = () => {
    maxOriginalDurMs = 0;
    for (let i = 0; i < payload.originalCues.length; i += 1) {
      const c = payload.originalCues[i];
      if (c && c.endMs - c.startMs > maxOriginalDurMs) {
        maxOriginalDurMs = c.endMs - c.startMs;
      }
    }
    maxTranslatedDurMs = 0;
    for (let i = 0; i < payload.translatedCues.length; i += 1) {
      const c = payload.translatedCues[i];
      if (c && c.endMs - c.startMs > maxTranslatedDurMs) {
        maxTranslatedDurMs = c.endMs - c.startMs;
      }
    }
  };
  recomputeMaxCueDurations();

  const createSvg = (paths: readonly string[], size = 14): SVGSVGElement => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path",
      );
      path.setAttribute("d", d);
      svg.append(path);
    }
    return svg;
  };

  // An update of FrilSub cuts the panels already shown off from it: no message
  // reaches them, and they put themselves back when removed.
  document.dispatchEvent(new Event(RETIRE_EVENT));
  for (const left of Array.from(document.querySelectorAll(`[${HOST_ATTR}]`))) {
    // One that does not know the event stays, but empty and out of sight.
    left.shadowRoot?.replaceChildren();
    left.removeAttribute(HOST_ATTR);
  }

  const host = document.createElement("div");
  host.setAttribute(HOST_ATTR, "true");
  // Players style, hide or move children they do not know, above all while
  // fullscreen. Only inline `!important` wins against their own `!important`.
  for (const [property, value] of [
    ["display", "block"],
    ["position", "fixed"],
    ["left", "0"],
    ["top", "0"],
    ["width", "0"],
    ["height", "0"],
    ["margin", "0"],
    ["padding", "0"],
    ["border", "0"],
    ["overflow", "visible"],
    ["visibility", "visible"],
    ["opacity", "1"],
    ["transform", "none"],
    ["filter", "none"],
    ["clip-path", "none"],
    ["contain", "none"],
    ["z-index", "2147483647"],
    ["pointer-events", "none"],
  ] as const) {
    host.style.setProperty(property, value, "important");
  }

  const shadow = host.attachShadow({ mode: "open" });

  const cssText = `
    :host {
      all: initial;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    .panel {
      pointer-events: auto;
      position: fixed;
      min-width: 280px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 16px);
      background: rgba(23, 23, 23, 0.92);
      color: #f5f5f5;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      display: flex;
      flex-direction: column;
      user-select: none;
      touch-action: none;
      font-size: 13px;
      line-height: 1.4;
      overflow: hidden;
    }
    @media (prefers-color-scheme: light) {
      .panel {
        background: rgba(255, 255, 255, 0.94);
        color: #171717;
        border-color: rgba(23, 23, 23, 0.14);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
      }
    }
    .panel.hidden {
      display: none;
    }
    .panel-tooltip {
      position: fixed;
      z-index: 2147483647;
      max-width: calc(100vw - 16px);
      padding: 4px 8px;
      border-radius: 5px;
      background: #262626;
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.2);
      font-size: 11px;
      line-height: 1.4;
      pointer-events: none;
      overflow-wrap: anywhere;
    }
    .panel-tooltip[hidden], .panel.hidden + .panel-tooltip {
      display: none;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 4px 6px;
      border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    }
    .drag-handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: #a3a3a3;
      cursor: grab;
      padding: 0;
      flex: 0 0 auto;
    }
    .drag-handle:active {
      cursor: grabbing;
    }
    .drag-handle:hover, .icon-btn:hover {
      background: rgba(128, 128, 128, 0.18);
      color: inherit;
    }
    .drag-handle:focus-visible, .icon-btn:focus-visible, .resize-handle:focus-visible, select:focus-visible {
      outline: 2px solid #1186ce;
      outline-offset: 1px;
    }
    @media (prefers-color-scheme: light) {
      .drag-handle, .icon-btn {
        color: #737373;
      }
    }
    .actions {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex: 0 0 auto;
    }
    .icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: #a3a3a3;
      cursor: pointer;
      padding: 0;
      flex: 0 0 24px;
    }
    .icon-btn[data-active="true"] {
      color: #38a3e6;
      background: transparent;
    }
    @media (prefers-color-scheme: light) {
      .icon-btn[data-active="true"] {
        color: #1186ce;
      }
    }
    .icon-btn.download-btn {
      flex: 0 0 auto;
      width: auto;
      min-width: 24px;
      gap: 4px;
      padding: 0 5px;
      background: #0f79b8;
      color: #fff;
      font-size: 11px;
      white-space: nowrap;
    }
    .icon-btn.download-btn svg {
      flex: 0 0 auto;
    }
    .icon-btn.download-btn:hover {
      background: #1186ce;
      color: #fff;
    }
    .icon-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .progress-track {
      display: none;
      height: 2px;
      width: 100%;
      background: rgba(128, 128, 128, 0.22);
      overflow: hidden;
      flex: 0 0 auto;
    }
    .progress-track.active {
      display: block;
    }
    .progress-fill {
      height: 100%;
      background: #1186ce;
      transition: width 0.16s ease;
    }
    .progress-fill.indeterminate {
      width: 38%;
      animation: panel-slide 1.1s ease-in-out infinite;
    }
    @keyframes panel-slide {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(300%); }
    }
    .body {
      position: relative;
      padding: 10px 16px 12px;
      min-height: 48px;
      flex: 1 1 auto;
      overflow-y: auto;
      scrollbar-width: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      gap: 4px;
    }
    .subtitle-text {
      margin: 0;
      width: 100%;
      font-size: 16px;
      font-weight: 500;
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: break-word;
      word-break: break-word;
      user-select: text;
    }
    .body::-webkit-scrollbar {
      display: none;
    }
    .language-controls {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-left: auto;
      flex: 0 0 auto;
    }
    .language-control, .player-control {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 24px;
      border: 1px solid rgba(128, 128, 128, 0.32);
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
      color: inherit;
      flex: 0 0 auto;
    }
    .language-control {
      min-width: 46px;
      width: auto;
    }
    .language-short {
      padding: 0 13px 0 5px;
      white-space: nowrap;
      font-size: 10px;
      font-weight: 600;
      pointer-events: none;
    }
    .player-short {
      position: absolute;
      left: 4px;
      right: 10px;
      text-align: center;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 10px;
      font-weight: 600;
      pointer-events: none;
    }
    .lang-chevron {
      position: absolute;
      right: 2px;
      color: #a3a3a3;
      pointer-events: none;
    }
    .player-control {
      width: 64px;
      display: none;
    }
    .language-select, .player-select {
      appearance: none;
      -webkit-appearance: none;
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      min-width: 0;
      border: 0;
      border-radius: inherit;
      padding: 0 3px;
      background: transparent;
      color: transparent;
      -webkit-text-fill-color: transparent;
      font: inherit;
      font-size: 10px;
      cursor: pointer;
    }
    .language-select option, .player-select option {
      background: #262626;
      color: #f5f5f5;
      -webkit-text-fill-color: #f5f5f5;
    }
    @media (prefers-color-scheme: light) {
      .language-control, .player-control {
        background: rgba(128, 128, 128, 0.08);
      }
      .language-select option, .player-select option {
        background: #f5f5f5;
        color: #171717;
        -webkit-text-fill-color: #171717;
      }
    }
    .language-control:focus-within, .player-control:focus-within {
      outline: 2px solid #1186ce;
      outline-offset: 1px;
    }
    .resize-handle {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 16px;
      height: 16px;
      border: 0;
      padding: 0;
      background: transparent;
      color: rgba(163, 163, 163, 0.65);
      cursor: nwse-resize;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 3px;
    }
    .resize-handle:hover {
      color: #38a3e6;
    }
    .source-control {
      position: relative;
      display: none;
      align-items: center;
      width: 34px;
      height: 24px;
      padding-left: 4px;
      border: 1px solid rgba(128, 128, 128, 0.32);
      border-radius: 5px;
      background: rgba(128, 128, 128, 0.08);
    }
    .source-control:focus-within {
      outline: 2px solid #1186ce;
      outline-offset: 1px;
    }
    .status-actions {
      display: none;
      gap: 6px;
      justify-content: center;
    }
    .text-btn {
      height: 26px;
      padding: 0 10px;
      border: 1px solid rgba(128, 128, 128, 0.4);
      border-radius: 5px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .text-btn.primary {
      border-color: #0f79b8;
      background: #0f79b8;
      color: #fff;
    }
    .text-btn:focus-visible {
      outline: 2px solid #1186ce;
      outline-offset: 1px;
    }
    .subtitle-text[data-late="true"] {
      opacity: 0.78;
    }
    .subtitle-status {
      margin: 0;
      font-size: 12px;
      color: #a3a3a3;
    }
    @media (prefers-color-scheme: light) {
      .subtitle-status {
        color: #737373;
      }
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    .spinning {
      animation: spin 1s linear infinite;
    }
  `;

  // Prefer Constructable Stylesheets (`adoptedStyleSheets`) so restrictive page
  // `style-src` CSP policies never block floating-panel styling.
  let styledViaAdopted = false;
  try {
    if (
      typeof CSSStyleSheet === "function" &&
      "adoptedStyleSheets" in shadow &&
      typeof CSSStyleSheet.prototype.replaceSync === "function"
    ) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      shadow.adoptedStyleSheets = [sheet];
      styledViaAdopted = true;
    }
  } catch {
    styledViaAdopted = false;
  }
  if (!styledViaAdopted) {
    const style = document.createElement("style");
    style.textContent = cssText;
    shadow.append(style);
  }

  const panel = document.createElement("section");
  panel.className = "panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "FrilSub");

  const bar = document.createElement("div");
  bar.className = "bar";

  const dragHandle = document.createElement("button");
  dragHandle.type = "button";
  dragHandle.className = "drag-handle";
  dragHandle.append(
    createSvg([
      "M5 9h.01",
      "M9 9h.01",
      "M13 9h.01",
      "M17 9h.01",
      "M5 15h.01",
      "M9 15h.01",
      "M13 15h.01",
      "M17 15h.01",
    ]),
  );

  const actions = document.createElement("div");
  actions.className = "actions";

  const languageControls = document.createElement("div");
  languageControls.className = "language-controls";

  const createLanguageControl = (id: string) => {
    const wrap = document.createElement("div");
    wrap.className = "language-control";
    const shortLabel = document.createElement("span");
    shortLabel.className = "language-short";
    const select = document.createElement("select");
    select.className = "language-select";
    select.id = id;
    const chevron = createSvg(["m6 9 6 6 6-6"], 10);
    chevron.classList.add("lang-chevron");
    wrap.append(shortLabel, select, chevron);
    languageControls.append(wrap);
    return { select, shortLabel };
  };

  const sourceField = document.createElement("div");
  sourceField.className = "source-control";
  const sourceSelect = document.createElement("select");
  sourceSelect.className = "language-select";
  sourceSelect.id = "frilsub-panel-source";
  const sourceChevron = createSvg(["m6 9 6 6 6-6"], 10);
  sourceChevron.classList.add("lang-chevron");
  sourceField.append(
    createSvg(["M3 5h18v14H3z", "M7 15h4", "M15 15h2", "M7 11h2", "M13 11h4"]),
    sourceSelect,
    sourceChevron,
  );
  languageControls.append(sourceField);

  const { select: srcSelect, shortLabel: srcShortLabel } =
    createLanguageControl("frilsub-panel-src");
  languageControls.append(createSvg(["M5 12h14", "m12 5 7 7-7 7"], 10));
  const { select: tgtSelect, shortLabel: tgtShortLabel } =
    createLanguageControl("frilsub-panel-tgt");

  const translateBtn = document.createElement("button");
  translateBtn.type = "button";
  translateBtn.className = "icon-btn";
  const translateIcon = createSvg([
    "m5 8 6 6",
    "m4 14 6-6 2-3",
    "M2 5h12",
    "M7 2h1",
    "m22 22-5-10-5 10",
    "M14 18h6",
  ]);
  translateBtn.append(translateIcon);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "icon-btn";
  closeBtn.append(createSvg(["M18 6 6 18", "m6 6 12 12"]));

  const resumeBtn = document.createElement("button");
  resumeBtn.type = "button";
  resumeBtn.className = "icon-btn";
  resumeBtn.append(createSvg(["M5 4v16", "m10 4 10 8-10 8z"]));

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "icon-btn download-btn";
  const downloadSize = document.createElement("span");
  downloadBtn.append(
    createSvg([
      "M12 15V3",
      "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
      "m7 10 5 5 5-5",
    ]),
    downloadSize,
  );

  actions.append(downloadBtn, resumeBtn, translateBtn, closeBtn);

  const playerField = document.createElement("div");
  playerField.className = "player-control";
  const playerShortLabel = document.createElement("span");
  playerShortLabel.className = "player-short";
  const playerSelect = document.createElement("select");
  playerSelect.className = "player-select";
  playerSelect.id = "frilsub-panel-player";
  const playerChevron = createSvg(["m6 9 6 6 6-6"], 10);
  playerChevron.classList.add("lang-chevron");
  playerField.append(playerShortLabel, playerSelect, playerChevron);
  bar.append(dragHandle, languageControls, playerField, actions);

  const progressTrack = document.createElement("div");
  progressTrack.className = "progress-track";
  progressTrack.setAttribute("role", "progressbar");
  progressTrack.setAttribute("aria-valuemin", "0");
  progressTrack.setAttribute("aria-valuemax", "100");
  const progressFill = document.createElement("div");
  progressFill.className = "progress-fill";
  progressTrack.append(progressFill);

  const body = document.createElement("div");
  body.className = "body";
  const subtitleTextEl = document.createElement("p");
  subtitleTextEl.className = "subtitle-text";
  // Not a live region: it changes every second.
  const statusEl = document.createElement("p");
  statusEl.className = "subtitle-status";
  statusEl.setAttribute("role", "status");
  const statusActions = document.createElement("div");
  statusActions.className = "status-actions";
  const statusBtn = document.createElement("button");
  statusBtn.type = "button";
  statusBtn.className = "text-btn primary";
  /** Whether it starts here, or else opens the popup. */
  let statusBtnStarts = false;
  statusActions.append(statusBtn);
  const resizeHandle = document.createElement("button");
  resizeHandle.type = "button";
  resizeHandle.className = "resize-handle";
  resizeHandle.append(createSvg(["M21 15 15 21", "M21 9 9 21"], 11));
  body.append(subtitleTextEl, statusEl, statusActions, resizeHandle);

  panel.append(bar, progressTrack, body);
  // The panel clips its contents; a shadow-root sibling stays visible,
  // including when the host is moved into the fullscreen element.
  const tooltip = document.createElement("div");
  tooltip.className = "panel-tooltip";
  tooltip.hidden = true;
  tooltip.setAttribute("aria-hidden", "true");
  shadow.append(panel, tooltip);

  let tooltipControl: HTMLElement | null = null;
  const hideTooltip = () => {
    tooltipControl = null;
    tooltip.hidden = true;
  };
  const showTooltip = (control: HTMLElement) => {
    const name = control.getAttribute("aria-label");
    // A control that went away while pointed at sends no leave event.
    if (!name || control.getClientRects().length === 0) {
      hideTooltip();
      return;
    }
    // The bar has room for a short code only, so the choice is written out.
    const chosen =
      control instanceof HTMLSelectElement
        ? control.selectedOptions[0]?.textContent
        : "";
    tooltipControl = control;
    tooltip.textContent =
      chosen && chosen !== name ? `${name}: ${chosen}` : name;
    tooltip.hidden = false;
    const rect = control.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    tooltip.style.left = `${Math.max(8, Math.min(rect.left + (rect.width - width) / 2, window.innerWidth - width - 8))}px`;
    const above = rect.top - height - 6;
    tooltip.style.top = `${above >= 8 ? above : Math.min(rect.bottom + 6, window.innerHeight - height - 8)}px`;
  };
  const refreshTooltip = () => {
    if (tooltipControl) showTooltip(tooltipControl);
  };
  const tooltipControls: readonly HTMLElement[] = [
    dragHandle,
    resizeHandle,
    translateBtn,
    resumeBtn,
    downloadBtn,
    closeBtn,
    srcSelect,
    tgtSelect,
    playerSelect,
    sourceSelect,
  ];
  for (const control of tooltipControls) {
    control.addEventListener("pointerenter", (event) => {
      // Not while something is dragged across the panel.
      if (event.buttons === 0) showTooltip(control);
    });
    control.addEventListener("pointerleave", hideTooltip);
    control.addEventListener("focus", () => {
      // A press focuses too, and would leave the tooltip behind a drag.
      if (control.matches(":focus-visible")) showTooltip(control);
    });
    control.addEventListener("blur", hideTooltip);
    control.addEventListener("pointerdown", hideTooltip);
    // Arrow keys move and resize the panel under it.
    control.addEventListener("keydown", hideTooltip);
    control.addEventListener("click", hideTooltip);
  }

  const stopBubble = (event: Event) => {
    event.stopPropagation();
  };
  for (const evt of [
    "click",
    "dblclick",
    "mousedown",
    "mouseup",
    "pointerdown",
    "pointerup",
    "keydown",
    "keyup",
  ]) {
    panel.addEventListener(evt, stopBubble);
  }

  const activeCuesForView = (): readonly OverlayCue[] =>
    payload.view === "translated"
      ? payload.translatedCues
      : payload.originalCues;

  const activeMaxDurForView = (): number =>
    payload.view === "translated" ? maxTranslatedDurMs : maxOriginalDurMs;

  // Binary-search O(log N) lookup with overlap window.
  const lookupCueText = (
    cues: readonly OverlayCue[],
    timeMs: number,
    maxDurMs: number,
  ): string => {
    const len = cues.length;
    if (!len || !Number.isFinite(timeMs) || timeMs < 0) return "";
    let lo = 0;
    let hi = len;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const item = cues[mid];
      if (item && item.startMs <= timeMs) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0) return "";
    const active: string[] = [];
    const floor = maxDurMs > 0 ? timeMs - maxDurMs : -1;
    for (let i = lo - 1; i >= 0; i -= 1) {
      const cue = cues[i];
      if (!cue) continue;
      if (floor >= 0 && cue.startMs < floor) break;
      if (cue.startMs <= timeMs && timeMs < cue.endMs) {
        active.push(cue.text);
      }
    }
    if (active.length <= 1) return active[0] ?? "";
    active.reverse();
    return active.join("\n");
  };

  const shadowOf = (element: Element): ShadowRoot | null => {
    if (element.shadowRoot) return element.shadowRoot;
    if (!(element instanceof HTMLElement)) return null;
    try {
      return chrome.dom?.openOrClosedShadowRoot?.(element) ?? null;
    } catch {
      return null;
    }
  };

  /** What really fills the screen: the document names only the shadow host. */
  const getFullscreenElement = (): Element | null => {
    let element = document.fullscreenElement;
    for (let depth = 0; element && depth < 20; depth += 1) {
      const inner: Element | null =
        shadowOf(element)?.fullscreenElement ?? null;
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  };

  const getMountContainer = (): Element | ShadowRoot => {
    const fsEl = getFullscreenElement();
    // Nothing appended to a player's or a frame's element is shown.
    if (
      !(fsEl instanceof HTMLElement) ||
      fsEl instanceof HTMLMediaElement ||
      fsEl instanceof HTMLIFrameElement
    ) {
      return document.documentElement;
    }
    // Children of an element with a shadow tree show only where it has a slot.
    return shadowOf(fsEl) ?? fsEl;
  };

  // The panel is placed in the window, which a fullscreen element fills.
  const getViewportDims = () => ({
    vw: window.innerWidth || document.documentElement.clientWidth || 640,
    vh: window.innerHeight || document.documentElement.clientHeight || 480,
  });

  // A player may build its content anew, in the page or in a shadow tree.
  const MAX_REMOUNTS = 12;
  let remounts = 0;
  let remountsSince = 0;
  const mountHost = () => {
    const target = getMountContainer();
    if (host.parentNode === target) return;
    const now = performance.now();
    if (now - remountsSince > 3_000) {
      remountsSince = now;
      remounts = 0;
    }
    // A page that removes it every time must not end in a race with it.
    remounts += 1;
    if (remounts > MAX_REMOUNTS) return;
    target.append(host);
    hostObserver.disconnect();
    hostObserver.observe(target, { childList: true });
  };
  const hostObserver = new MutationObserver(() => {
    if (!destroyed && !host.isConnected) syncFullscreenPresentation();
  });

  const applyDimensions = () => {
    const { vw, vh } = getViewportDims();
    const maxAllowedW = Math.max(
      MIN_W,
      Math.min(MAX_W, Math.floor(vw - MARGIN * 2)),
    );
    panelWidth = Math.min(maxAllowedW, Math.max(MIN_W, panelWidth));
    panel.style.width = `${panelWidth}px`;
    const compact = panelWidth < 400;
    panel.dataset.compact = String(compact);
    const compactMinHeight = 121;
    panel.style.minHeight = compact ? `${compactMinHeight}px` : "";
    if (panelHeight !== undefined) {
      const maxAllowedH = Math.max(
        compact ? compactMinHeight : MIN_H,
        Math.min(MAX_H, Math.floor(vh * 0.65)),
      );
      panelHeight = Math.min(
        maxAllowedH,
        Math.max(compact ? compactMinHeight : MIN_H, panelHeight),
      );
      panel.style.height = `${panelHeight}px`;
    } else {
      panel.style.height = "";
    }
    panelFontSize = computeFontSize(panelWidth, panelHeight);
    subtitleTextEl.style.fontSize = `${panelFontSize}px`;
    subtitleTextEl.style.lineHeight = panelFontSize >= 22 ? "1.35" : "1.45";
    body.style.padding =
      panelWidth >= 560 ? "12px 20px 14px" : "10px 16px 12px";
  };

  const applyPosition = () => {
    applyDimensions();
    const { vw, vh } = getViewportDims();
    const rect = panel.getBoundingClientRect();
    const pw = rect.width || panelWidth;
    const ph = rect.height || panelHeight || 88;
    const maxLeft = Math.max(MARGIN, vw - pw - MARGIN);
    const maxTop = Math.max(MARGIN, vh - ph - MARGIN);
    const left = Math.round(MARGIN + posXRatio * Math.max(0, maxLeft - MARGIN));
    const top = Math.round(MARGIN + posYRatio * Math.max(0, maxTop - MARGIN));
    panel.style.left = `${Math.min(maxLeft, Math.max(MARGIN, left))}px`;
    panel.style.top = `${Math.min(maxTop, Math.max(MARGIN, top))}px`;
  };

  const persistPosition = () => {
    void send({
      type: "PANEL_SET_POSITION",
      position: {
        xRatio: posXRatio,
        yRatio: posYRatio,
        width: panelWidth,
        ...(panelHeight !== undefined ? { height: panelHeight } : {}),
      },
    }).catch(() => undefined);
  };

  const moveByDelta = (dx: number, dy: number, persist: boolean) => {
    const rect = panel.getBoundingClientRect();
    const { vw, vh } = getViewportDims();
    const maxLeft = Math.max(MARGIN, vw - rect.width - MARGIN);
    const maxTop = Math.max(MARGIN, vh - rect.height - MARGIN);
    const nextLeft = Math.min(maxLeft, Math.max(MARGIN, rect.left + dx));
    const nextTop = Math.min(maxTop, Math.max(MARGIN, rect.top + dy));
    posXRatio =
      maxLeft > MARGIN ? (nextLeft - MARGIN) / (maxLeft - MARGIN) : 0.5;
    posYRatio = maxTop > MARGIN ? (nextTop - MARGIN) / (maxTop - MARGIN) : 0.86;
    panel.style.left = `${Math.round(nextLeft)}px`;
    panel.style.top = `${Math.round(nextTop)}px`;
    if (persist) persistPosition();
  };

  let dragStartX = 0;
  let dragStartY = 0;
  let dragging = false;
  dragHandle.addEventListener("pointerdown", (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    try {
      dragHandle.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture.
    }
  });
  dragHandle.addEventListener("pointermove", (event: PointerEvent) => {
    if (!dragging) return;
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    moveByDelta(dx, dy, false);
  });
  const endDrag = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    try {
      dragHandle.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore.
    }
    persistPosition();
  };
  dragHandle.addEventListener("pointerup", endDrag);
  dragHandle.addEventListener("pointercancel", endDrag);

  dragHandle.addEventListener("keydown", (event: KeyboardEvent) => {
    const step = event.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveByDelta(-step, 0, true);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      moveByDelta(step, 0, true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveByDelta(0, -step, true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      moveByDelta(0, step, true);
    } else if (event.key === "Home") {
      event.preventDefault();
      posXRatio = 0.5;
      posYRatio = 0.86;
      applyPosition();
      persistPosition();
    }
  });

  // User-controlled width/height resizing via corner handle (pointer + keyboard).
  let resizing = false;
  let resizeStartX = 0;
  let resizeStartY = 0;
  let resizeInitW = DEFAULT_W;
  let resizeInitH = MIN_H;
  let resizeInitLeft = MARGIN;
  let resizeInitTop = MARGIN;
  resizeHandle.addEventListener("pointerdown", (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    resizing = true;
    resizeStartX = event.clientX;
    resizeStartY = event.clientY;
    resizeInitW = rect.width || panelWidth;
    resizeInitH = rect.height || panelHeight || MIN_H;
    resizeInitLeft = rect.left;
    resizeInitTop = rect.top;
    try {
      resizeHandle.setPointerCapture(event.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture.
    }
  });
  resizeHandle.addEventListener("pointermove", (event: PointerEvent) => {
    if (!resizing) return;
    const { vw, vh } = getViewportDims();
    const dx = event.clientX - resizeStartX;
    const dy = event.clientY - resizeStartY;
    const maxWFromAnchor = Math.max(
      MIN_W,
      Math.min(MAX_W, Math.floor(vw - MARGIN - resizeInitLeft)),
    );
    const maxHFromAnchor = Math.max(
      MIN_H,
      Math.min(
        MAX_H,
        Math.floor(vh * 0.65),
        Math.floor(vh - MARGIN - resizeInitTop),
      ),
    );
    panelWidth = Math.min(
      maxWFromAnchor,
      Math.max(MIN_W, Math.round(resizeInitW + dx)),
    );
    panelHeight = Math.min(
      maxHFromAnchor,
      Math.max(MIN_H, Math.round(resizeInitH + dy)),
    );
    applyDimensions();
    const maxLeft = Math.max(MARGIN, vw - panelWidth - MARGIN);
    const maxTop = Math.max(MARGIN, vh - panelHeight - MARGIN);
    const clampedLeft = Math.min(
      maxLeft,
      Math.max(MARGIN, Math.round(resizeInitLeft)),
    );
    const clampedTop = Math.min(
      maxTop,
      Math.max(MARGIN, Math.round(resizeInitTop)),
    );
    panel.style.left = `${clampedLeft}px`;
    panel.style.top = `${clampedTop}px`;
    posXRatio =
      maxLeft > MARGIN ? (clampedLeft - MARGIN) / (maxLeft - MARGIN) : 0.5;
    posYRatio =
      maxTop > MARGIN ? (clampedTop - MARGIN) / (maxTop - MARGIN) : 0.86;
  });
  const endResize = (event: PointerEvent) => {
    if (!resizing) return;
    resizing = false;
    try {
      resizeHandle.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore.
    }
    persistPosition();
  };
  resizeHandle.addEventListener("pointerup", endResize);
  resizeHandle.addEventListener("pointercancel", endResize);
  resizeHandle.addEventListener("keydown", (event: KeyboardEvent) => {
    const stepW = event.shiftKey ? 48 : 20;
    const stepH = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      panelWidth += stepW;
      applyPosition();
      persistPosition();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      panelWidth -= stepW;
      applyPosition();
      persistPosition();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      panelHeight = Math.round((panelHeight ?? rect.height ?? MIN_H) + stepH);
      applyPosition();
      persistPosition();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const rect = panel.getBoundingClientRect();
      panelHeight = Math.round((panelHeight ?? rect.height ?? MIN_H) - stepH);
      applyPosition();
      persistPosition();
    } else if (event.key === "Home") {
      event.preventDefault();
      panelWidth = DEFAULT_W;
      panelHeight = undefined;
      applyPosition();
      persistPosition();
    }
  });

  const clearNativeTrack = () => {
    if (nativeTrack) {
      nativeTrack.mode = "disabled";
      for (const cue of nativeCueMap.values()) {
        try {
          nativeTrack.removeCue(cue);
        } catch {
          // Already detached.
        }
      }
      nativeCueMap.clear();
    }
    dropLateNativeCue();
    nativeTrackActive = false;
  };

  /** A caption that arrived late, shown by Chrome from now on. */
  let lateNativeCue: VTTCue | null = null;
  const dropLateNativeCue = () => {
    if (!lateNativeCue) return;
    try {
      nativeTrack?.removeCue(lateNativeCue);
    } catch {
      // Already detached.
    }
    lateNativeCue = null;
  };
  const syncLateNativeCue = (
    late: { text: string; endMs: number } | null,
    timeMs: number,
  ) => {
    if (!nativeTrack || !late || typeof VTTCue !== "function") {
      dropLateNativeCue();
      return;
    }
    const text = encodeCueText(late.text);
    if (lateNativeCue?.text === text) return;
    dropLateNativeCue();
    const cue = new VTTCue(
      timeMs / 1000,
      (late.endMs + lateLimitMs()) / 1000,
      text,
    );
    nativeTrack.addCue(cue);
    lateNativeCue = cue;
  };
  const encodeCueText = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const syncNativeTrack = () => {
    if (!nativeTrackActive || !boundVideo || typeof VTTCue !== "function") {
      return;
    }
    scope.__frilsubNativeTracks ??= new WeakMap<
      HTMLMediaElement,
      Map<string, TextTrack>
    >();
    let tracksByLabel = scope.__frilsubNativeTracks.get(boundVideo);
    if (!tracksByLabel) {
      tracksByLabel = new Map<string, TextTrack>();
      scope.__frilsubNativeTracks.set(boundVideo, tracksByLabel);
    }
    const label = payload.trackLabel || "FrilSub";
    let track = tracksByLabel.get(label);
    if (!track) {
      track = boundVideo.addTextTrack("subtitles", label);
      tracksByLabel.set(label, track);
    }
    if (nativeTrack && nativeTrack !== track) {
      clearNativeTrack();
      nativeTrackActive = true;
    }
    nativeTrack = track;
    const cues = activeCuesForView();
    const nextKeys = new Set<string>();
    for (const item of cues) {
      const key = `${item.startMs}:${item.endMs}:${item.text}`;
      nextKeys.add(key);
      if (!nativeCueMap.has(key)) {
        try {
          const cue = new VTTCue(
            item.startMs / 1000,
            item.endMs / 1000,
            encodeCueText(item.text),
          );
          nativeTrack.addCue(cue);
          nativeCueMap.set(key, cue);
        } catch {
          // Ignore invalid cue bounds.
        }
      }
    }
    for (const [key, cue] of nativeCueMap.entries()) {
      if (!nextKeys.has(key)) {
        try {
          nativeTrack.removeCue(cue);
        } catch {
          // Ignore.
        }
        nativeCueMap.delete(key);
      }
    }
    nativeTrack.mode =
      cues.length > 0 && !timelineIsUncertain() ? "showing" : "hidden";
  };

  const retryHandover = (limit: number): boolean => {
    handoverTries += 1;
    if (handoverTries > limit) return false;
    window.clearTimeout(handoverTimer);
    handoverTimer = window.setTimeout(
      syncFullscreenPresentation,
      150 * handoverTries,
    );
    return true;
  };

  const askHandover = async (
    active: boolean,
    details: Record<string, unknown> = {},
  ) => {
    handoverId = Math.max(handoverId, payload.handover) + 1;
    const id = handoverId;
    const reply = (await send({
      type: "PANEL_PLAYER_FULLSCREEN",
      active,
      handover: id,
      ...details,
    }).catch(() => null)) as {
      ok?: boolean;
      refused?: boolean;
      handover?: number;
    } | null;
    // The player entered or left fullscreen again meanwhile.
    if (destroyed || id !== handoverId) return null;
    // The service worker is ahead, so the next try starts from there.
    if (reply?.handover) handoverId = Math.max(handoverId, reply.handover);
    return reply ?? {};
  };

  /** Asks for the panel in the player's frame, which covers this page. */
  const requestHandover = async (frame: HTMLIFrameElement) => {
    handover = "asked";
    mayHaveFramePanel = true;
    // Frames of another site can be compared, but not looked into.
    let index = 0;
    while (index < window.length && window[index] !== frame.contentWindow) {
      index += 1;
    }
    const reply = await askHandover(
      true,
      index < window.length ? { fullscreenIndex: index } : {},
    );
    if (!reply) return;
    if (reply.ok) {
      handover = "done";
      handoverTries = 0;
    } else if (reply.refused) {
      handover = "refused";
      mayHaveFramePanel = false;
    } else {
      handover = "none";
      retryHandover(5);
    }
  };

  /** Shows this panel again after the one in the frame is gone. */
  const endHandover = async () => {
    handover = "returning";
    const reply = await Promise.race([
      askHandover(false),
      new Promise<{ ok?: boolean; silent?: boolean }>((resolve) =>
        window.setTimeout(resolve, HANDOVER_TIMEOUT_MS, { silent: true }),
      ),
    ]);
    if (!reply || destroyed || handover !== "returning") return;
    handover = "none";
    // Without any answer there is nobody left who could show another panel.
    if (reply.ok || !retryHandover("silent" in reply ? 1 : 4)) {
      handoverTries = 0;
      mayHaveFramePanel = false;
      syncFullscreenPresentation();
    }
  };

  const syncFullscreenPresentation = () => {
    if (destroyed) return;
    const fsEl = getFullscreenElement();
    if (payload.hostFrameId === 0) {
      if (fsEl instanceof HTMLIFrameElement) {
        // The frame covers this page, so nothing shown here could be seen.
        if (handover === "returning") handover = "none";
        clearNativeTrack();
        panel.classList.add("hidden");
        if (isRemote() && handover === "none") void requestHandover(fsEl);
        return;
      }
      if (mayHaveFramePanel) {
        panel.classList.add("hidden");
        if (handover !== "returning") {
          window.clearTimeout(handoverTimer);
          if (handover !== "none") handoverTries = 0;
          void endHandover();
        }
        return;
      }
      handover = "none";
    } else {
      if (fsEl) wasFrameFullscreen = true;
      else if (wasFrameFullscreen) {
        // The page shows its own panel again; this one is about to be closed.
        clearNativeTrack();
        panel.classList.add("hidden");
        return;
      }
    }
    const webkitFs = Boolean(
      boundVideo &&
        (
          boundVideo as HTMLMediaElement & {
            webkitDisplayingFullscreen?: boolean;
          }
        ).webkitDisplayingFullscreen,
    );
    const isNativeVideoFullscreen =
      (boundVideo !== null && fsEl === boundVideo) || webkitFs;

    if (isNativeVideoFullscreen) {
      panel.classList.add("hidden");
      nativeTrackActive = true;
      syncNativeTrack();
      return;
    }

    if (nativeTrackActive) {
      clearNativeTrack();
    }
    panel.classList.remove("hidden");
    mountHost();
    applyPosition();
  };

  const onFullscreenChange = () => {
    hideTooltip();
    if (!isExtensionAlive()) {
      stop(false);
      return;
    }
    remounts = 0;
    handoverTries = 0;
    syncFullscreenPresentation();
  };

  // An advert in the same player has another length than the heard video.
  const showsOtherMediaWhileListening = (): boolean =>
    Boolean(payload.listeningDurationMs) &&
    Math.abs(
      (boundVideo?.duration ?? 0) * 1000 - (payload.listeningDurationMs ?? 0),
    ) > 1_500;

  /** The cues may belong to other media than what is on the screen. */
  const timelineIsUncertain = (): boolean =>
    sourceBeforeSwap !== null || showsOtherMediaWhileListening();

  // A line may be ready only just before its time is over, or before the next
  // line begins. It then stays this long, above the next line if there is one,
  // so that nothing only flashes and no line is delayed for another.
  const MIN_SHOWN_MS = 1_000;
  /** More than this after its start, a line counts as having come late. */
  const LATE_START_MS = 250;
  let shownLines = { text: "", sinceMs: 0, cameLate: false };
  let heldLines: readonly { text: string; untilMs: number }[] = [];
  const forgetShownLines = () => {
    shownLines = { text: "", sinceMs: 0, cameLate: false };
    heldLines = [];
  };
  const withHeldLines = (
    text: string,
    cameLate: boolean,
    cues: readonly OverlayCue[],
  ): string => {
    const nowMs = performance.now();
    if (text !== shownLines.text) {
      const untilMs = shownLines.sinceMs + MIN_SHOWN_MS;
      if (shownLines.cameLate && shownLines.text && nowMs < untilMs) {
        heldLines = [...heldLines, { text: shownLines.text, untilMs }];
      }
      shownLines = { text, sinceMs: nowMs, cameLate };
    }
    if (heldLines.length === 0) return text;
    heldLines = heldLines.filter(({ untilMs }) => nowMs < untilMs);
    const lines = text ? text.split("\n") : [];
    const earlier = heldLines
      .flatMap((held) => held.text.split("\n"))
      .filter(
        (line, i, all) =>
          !lines.includes(line) &&
          all.indexOf(line) === i &&
          // Not a text that was corrected, or that is of another view.
          cues.some((cue) => cue.text.split("\n").includes(line)),
      );
    return [...earlier, ...lines]
      .slice(-Math.max(MAX_LATE_LINES, lines.length))
      .join("\n");
  };

  // A playing tab is heard first and recognized afterwards, so its captions
  // come late. The newest one is then shown, marked as late, for this long at
  // most. Its times stay as they are.
  const LATE_LIMIT_MS = 8_000;
  /** In media time, which passes faster at a higher speed. */
  const lateLimitMs = (): number => {
    const rate = boundVideo?.playbackRate ?? 1;
    return LATE_LIMIT_MS * Math.min(2, Math.max(1, rate));
  };
  // Several lines may arrive at once or in quick succession, more so when they
  // are translated. Those that had no time to be read stay with the newest.
  const LATE_READ_MS = 1_500;
  const MAX_LATE_LINES = 3;
  /** Starts of the first and last late line shown, and since when. */
  const NO_LATE_LINES = { firstMs: -1, lastMs: -1, sinceMs: -LATE_READ_MS };
  let lateLines = NO_LATE_LINES;
  const lateCaption = (
    cues: readonly OverlayCue[],
    timeMs: number,
  ): { text: string; endMs: number } | null => {
    if (payload.listeningDurationMs === undefined) return null;
    let lo = 0;
    let hi = cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((cues[mid]?.startMs ?? 0) <= timeMs) lo = mid + 1;
      else hi = mid;
    }
    const last = cues[lo - 1];
    if (
      !last ||
      // Heard before the viewer jumped, so not what led up to this moment.
      last.startMs < lastJumpMs - 250 ||
      timeMs - last.endMs > lateLimitMs() ||
      // This moment was heard already, and nobody spoke.
      payload.processedRanges?.some(
        ([start, end]) => timeMs >= start && timeMs < end,
      )
    ) {
      return null;
    }
    if (last.startMs > lateLines.lastMs) {
      const wasRead = timeMs - lateLines.sinceMs >= LATE_READ_MS;
      const afterMs = wasRead ? lateLines.lastMs : lateLines.firstMs - 1;
      let first = last;
      for (let i = lo - 2; i >= 0 && i > lo - 1 - MAX_LATE_LINES; i -= 1) {
        const cue = cues[i];
        if (
          !cue ||
          cue.startMs <= afterMs ||
          cue.startMs < lastJumpMs - 250 ||
          timeMs - cue.endMs > lateLimitMs()
        ) {
          break;
        }
        first = cue;
      }
      lateLines = {
        firstMs: first.startMs,
        lastMs: last.startMs,
        sinceMs: timeMs,
      };
    }
    const lines = [last.text];
    for (let i = lo - 2; i >= 0; i -= 1) {
      const cue = cues[i];
      if (!cue || cue.startMs < lateLines.firstMs) break;
      lines.unshift(cue.text);
    }
    return { text: lines.join("\n"), endMs: last.endMs };
  };

  /**
   * What is still being made for this moment, or "" if nothing is missing. Only
   * until the first line is there: later, the progress bar says enough.
   */
  const pendingText = (timeMs: number): string => {
    const { processedRanges, labels } = payload;
    if (timelineIsUncertain() || activeCuesForView().length > 0) return "";
    const waitsForTranslation =
      payload.view === "translated" &&
      payload.translationStatus.state === "translating" &&
      Boolean(lookupCueText(payload.originalCues, timeMs, maxOriginalDurMs));
    if (!processedRanges) return waitsForTranslation ? labels.translating : "";
    // Listening always runs behind what plays; only a longer gap is news.
    const lagMs = payload.listeningDurationMs === undefined ? 0 : lateLimitMs();
    const processed = processedRanges.some(
      ([start, end]) =>
        timeMs >= start && timeMs < end + (end > lastJumpMs ? lagMs : 0),
    );
    if (!processed) return labels.generatingSubtitles;
    return waitsForTranslation ? labels.translating : "";
  };

  const renderSubtitle = () => {
    if (destroyed) return;
    const cues = activeCuesForView();
    const timeMs =
      boundVideo && Number.isFinite(boundVideo.currentTime)
        ? Math.round(boundVideo.currentTime * 1000)
        : 0;
    // While a source swap is undecided, the cues may belong to other media.
    const isShowable = boundVideo !== null && !timelineIsUncertain();
    const onTime = isShowable
      ? lookupCueText(cues, timeMs, activeMaxDurForView())
      : "";
    // What is seen on time is not repeated with the late lines after it.
    if (onTime) {
      lateLines = { firstMs: timeMs, lastMs: timeMs, sinceMs: -LATE_READ_MS };
    }
    const late = isShowable && !onTime ? lateCaption(cues, timeMs) : null;
    if (!isShowable) forgetShownLines();
    const activeText = withHeldLines(
      onTime || (late?.text ?? ""),
      Boolean(late) ||
        onTime ===
          lookupCueText(cues, timeMs - LATE_START_MS, activeMaxDurForView()),
      cues,
    );
    const isLate = String(Boolean(late));
    if (subtitleTextEl.dataset.late !== isLate)
      subtitleTextEl.dataset.late = isLate;
    if (nativeTrackActive) syncLateNativeCue(late, timeMs);

    if (activeText !== lastRenderedSubtitle) {
      lastRenderedSubtitle = activeText;
      subtitleTextEl.textContent = activeText;
      subtitleTextEl.style.display = activeText ? "block" : "none";
    }

    const isProcessing =
      payload.generationStatus.state === "extracting" ||
      payload.generationStatus.state === "downloading" ||
      payload.generationStatus.state === "generating" ||
      payload.translationStatus.state === "detecting" ||
      payload.translationStatus.state === "downloading" ||
      payload.translationStatus.state === "translating";

    // Reserve inline messages strictly for actionable consent requirements,
    // genuine errors, and non-processing unavailable/empty states. Routine
    // numerical progress is conveyed solely by the thin progress bar + tooltip.
    let statusText = "";
    const waitsForConsent =
      payload.generationStatus.state === "needs_consent" ||
      (payload.translationStatus.state === "needs_consent" &&
        // Not in the way of someone who asked for the original.
        !(payload.viewChosen && payload.view === "original"));
    if (inlineNotice) {
      statusText = inlineNotice;
    } else if (payload.errorMessage) {
      statusText = payload.errorMessage;
    } else if (payload.noticeMessage) {
      statusText = payload.noticeMessage;
    } else if (waitsForConsent) {
      statusText = payload.consent?.text ?? "";
    } else if (isProcessing) {
      if (!activeText) statusText = pendingText(timeMs);
    } else {
      if (!payload.hasOriginalTrack) {
        statusText =
          payload.emptyHintKind === "detection_off"
            ? payload.labels.hintDetectionOff
            : payload.labels.hintNoSubtitles;
      } else if (!payload.hasOriginalTiming) {
        statusText = payload.labels.untimedSubtitlesHint;
      } else if (payload.view === "translated" && !payload.hasTranslatedTrack) {
        statusText = payload.labels.notTranslatedYet;
      }
    }

    if (statusText !== lastRenderedStatus) {
      lastRenderedStatus = statusText;
      statusEl.textContent = statusText;
      statusEl.style.display = statusText ? "block" : "none";
    }

    const consent = waitsForConsent ? payload.consent : undefined;
    const downloadDisplay = consent ? "" : "none";
    if (downloadBtn.style.display !== downloadDisplay) {
      downloadBtn.style.display = downloadDisplay;
    }
    if (consent) {
      if (downloadBtn.getAttribute("aria-label") !== consent.label) {
        downloadBtn.setAttribute("aria-label", consent.label);
      }
      const size = consent.size ?? "";
      if (downloadSize.textContent !== size) downloadSize.textContent = size;
      downloadSize.style.display = size ? "" : "none";
    }

    // Without subtitles, the one thing to do is to make them.
    const offersStart =
      !payload.hasOriginalTrack &&
      Boolean(payload.canGenerateAudio) &&
      !payload.listensAgain &&
      !payload.noticeMessage &&
      !waitsForConsent &&
      !isProcessing;
    // What only the popup can do is one click away from here.
    const offersPopup =
      !offersStart &&
      Boolean(payload.canOpenPopup) &&
      !waitsForConsent &&
      !isProcessing &&
      (payload.listensAgain ||
        (!payload.hasOriginalTrack &&
          (payload.emptyHintKind === "detection_off" ||
            payload.emptyHintKind === "unsupported_stream")));
    statusBtnStarts = offersStart;
    const actionText = offersStart
      ? payload.labels.generate
      : payload.labels.openPopup;
    if (statusBtn.textContent !== actionText) {
      statusBtn.textContent = actionText;
      if (offersStart) {
        statusBtn.setAttribute(
          "aria-label",
          `${actionText} · ${payload.labels.generateNotice}`,
        );
      } else {
        statusBtn.removeAttribute("aria-label");
      }
    }
    const actionDisplay = offersStart || offersPopup ? "flex" : "none";
    if (statusActions.style.display !== actionDisplay)
      statusActions.style.display = actionDisplay;
  };

  const stopRaf = () => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const tickRaf = () => {
    if (destroyed || !boundVideo || boundVideo.paused || boundVideo.ended) {
      rafId = null;
      return;
    }
    renderSubtitle();
    if (remote?.isQuiet() && performance.now() - watchedAt > 5_000) {
      watchRemotePlayer();
    }
    rafId = requestAnimationFrame(tickRaf);
  };

  const ensureRaf = () => {
    if (
      boundVideo &&
      !boundVideo.paused &&
      !boundVideo.ended &&
      rafId === null
    ) {
      rafId = requestAnimationFrame(tickRaf);
    }
  };

  const onVideoSyncEvent = (event?: Event) => {
    if (!isExtensionAlive()) {
      stop(false);
      return;
    }
    if (event?.type === "seeking" && boundVideo) {
      lastJumpMs = boundVideo.currentTime * 1000;
      lateLines = NO_LATE_LINES;
      forgetShownLines();
    }
    rememberPlayback();
    renderSubtitle();
    if (boundVideo && !boundVideo.paused && !boundVideo.ended) {
      ensureRaf();
    } else {
      stopRaf();
    }
  };

  // A player that swaps `src` to change quality keeps the same recording: same
  // length, same position. Decide once the new source reports both.
  let sourceBeforeSwap: {
    durationMs: number;
    timeMs: number;
    at: number;
  } | null = null;
  let swapTimer: number | null = null;
  let lastKnownTimeMs = 0;
  /** Where the viewer last jumped to. */
  let lastJumpMs = 0;
  let lastKnownDurationMs = 0;

  const rememberPlayback = () => {
    if (!boundVideo || sourceBeforeSwap) return;
    if (Number.isFinite(boundVideo.duration) && boundVideo.duration > 0) {
      lastKnownDurationMs = boundVideo.duration * 1000;
      lastKnownTimeMs = boundVideo.currentTime * 1000;
    }
  };

  const settleSourceSwap = () => {
    swapTimer = null;
    const before = sourceBeforeSwap;
    sourceBeforeSwap = null;
    if (!before || !boundVideo) return;
    const movedMs = boundVideo.currentTime * 1000 - before.timeMs;
    // It may have played on meanwhile, at whatever speed.
    const playedMs =
      (performance.now() - before.at) * Math.max(1, boundVideo.playbackRate);
    const sameRecording =
      before.timeMs > 1_000 &&
      Math.abs(boundVideo.duration * 1000 - before.durationMs) < 250 &&
      movedMs > -5_000 &&
      movedMs < playedMs + 5_000;
    if (sameRecording || payload.listeningDurationMs !== undefined) {
      renderSubtitle();
      if (nativeTrackActive) syncNativeTrack();
    } else clearSubtitlesForVideoReplacement();
  };

  const clearSubtitlesForVideoReplacement = () => {
    inlineNotice = null;
    const { errorMessage: _clearErr, ...restPayload } = payload;
    payload = {
      ...restPayload,
      originalCues: [],
      translatedCues: [],
      hasOriginalTrack: false,
      hasOriginalTiming: false,
      hasTranslatedTrack: false,
      view: "original",
      translationStatus: { state: "idle" },
      generationStatus: { state: "idle" },
    };
    recomputeMaxCueDurations();
    if (nativeTrackActive) syncNativeTrack();
    syncControls();
    renderSubtitle();
    void send({ type: "PANEL_VIDEO_REPLACED" }).catch(() => undefined);
  };

  const onVideoSourceReplaced = () => {
    if (!boundVideo) return;
    const nextSrc = boundVideo.currentSrc || boundVideo.src || "";
    if (boundVideoSrc && nextSrc && nextSrc !== boundVideoSrc) {
      boundVideoSrc = nextSrc;
      sourceBeforeSwap ??= {
        durationMs: lastKnownDurationMs,
        timeMs: lastKnownTimeMs,
        at: performance.now(),
      };
      renderSubtitle();
      if (nativeTrackActive) syncNativeTrack();
      if (swapTimer !== null) window.clearTimeout(swapTimer);
      swapTimer = window.setTimeout(settleSourceSwap, 2_500);
    } else if (!boundVideoSrc && nextSrc) {
      boundVideoSrc = nextSrc;
      // Loaded only now. Subtitles found for it before are still its own.
      if (!payload.hasOriginalTrack) {
        void send({ type: "PANEL_VIDEO_REPLACED" }).catch(() => undefined);
      }
    } else if (nextSrc) {
      boundVideoSrc = nextSrc;
    }
  };

  const detachVideo = () => {
    stopRaf();
    clearNativeTrack();
    if (!boundVideo) return;
    boundVideo.removeEventListener("timeupdate", onVideoSyncEvent);
    boundVideo.removeEventListener("seeking", onVideoSyncEvent);
    boundVideo.removeEventListener("seeked", onVideoSyncEvent);
    boundVideo.removeEventListener("play", onVideoSyncEvent);
    boundVideo.removeEventListener("pause", onVideoSyncEvent);
    boundVideo.removeEventListener("ratechange", onVideoSyncEvent);
    boundVideo.removeEventListener("loadedmetadata", onVideoSyncEvent);
    boundVideo.removeEventListener("loadeddata", onVideoSourceReplaced);
    boundVideo.removeEventListener("loadstart", onVideoSourceReplaced);
    boundVideo.removeEventListener("emptied", onVideoSourceReplaced);
    boundVideo.removeEventListener(
      "webkitbeginfullscreen",
      syncFullscreenPresentation,
    );
    boundVideo.removeEventListener(
      "webkitendfullscreen",
      syncFullscreenPresentation,
    );
    if (swapTimer !== null) window.clearTimeout(swapTimer);
    swapTimer = null;
    sourceBeforeSwap = null;
    boundVideo = null;
    boundVideoSrc = "";
  };

  // Strictly resolve ONLY the requested playerId when specified; never silently
  // fall back to an unrelated video when an explicitly selected player is gone.
  const resolveVideoElement = (
    targetPlayerId: string | null,
  ): HTMLMediaElement | null => {
    if (isRemote()) {
      if (!targetPlayerId) return null;
      if (remote?.playerId !== targetPlayerId) {
        remote = createRemotePlayer(targetPlayerId);
      }
      return remote.media;
    }
    remote = null;
    if (targetPlayerId) {
      return (
        scope.__frilsubPlayers?.elements.get(targetPlayerId)?.deref() ?? null
      );
    }
    const videos = Array.from(
      document.querySelectorAll<HTMLMediaElement>("video, audio"),
    );
    const visiblePlaying = videos.find((v) => {
      const r = v.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !v.paused;
    });
    if (visiblePlaying) return visiblePlaying;
    const visibleAny = videos.find((v) => {
      const r = v.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    return visibleAny ?? videos[0] ?? null;
  };

  const bindVideo = (targetPlayerId: string | null) => {
    const nextVideo = resolveVideoElement(targetPlayerId);
    if (nextVideo === boundVideo) return;
    detachVideo();
    boundVideo = nextVideo;
    if (!boundVideo) return;
    boundVideoSrc = boundVideo.currentSrc || boundVideo.src || "";
    boundVideo.addEventListener("timeupdate", onVideoSyncEvent);
    boundVideo.addEventListener("seeking", onVideoSyncEvent);
    boundVideo.addEventListener("seeked", onVideoSyncEvent);
    boundVideo.addEventListener("play", onVideoSyncEvent);
    boundVideo.addEventListener("pause", onVideoSyncEvent);
    boundVideo.addEventListener("ratechange", onVideoSyncEvent);
    boundVideo.addEventListener("loadedmetadata", onVideoSyncEvent);
    boundVideo.addEventListener("loadeddata", onVideoSourceReplaced);
    boundVideo.addEventListener("loadstart", onVideoSourceReplaced);
    boundVideo.addEventListener("emptied", onVideoSourceReplaced);
    boundVideo.addEventListener(
      "webkitbeginfullscreen",
      syncFullscreenPresentation,
    );
    boundVideo.addEventListener(
      "webkitendfullscreen",
      syncFullscreenPresentation,
    );
    if (!boundVideo.paused && !boundVideo.ended) ensureRaf();
    watchRemotePlayer();
  };

  /** Asks for the clock of a player in a frame; again if it went quiet. */
  const watchRemotePlayer = () => {
    if (!remote || boundVideo !== remote.media) return;
    watchedAt = performance.now();
    void send({ type: "PANEL_WATCH_PLAYER", playerId: remote.playerId }).catch(
      () => undefined,
    );
  };

  const populateSelect = (
    select: HTMLSelectElement,
    options: readonly { value: string; text: string }[],
    selectedValue: string,
  ) => {
    select.textContent = "";
    for (const opt of options) {
      const el = document.createElement("option");
      el.value = opt.value;
      el.textContent = opt.text;
      select.append(el);
    }
    select.value = selectedValue;
  };

  const syncControls = () => {
    const { labels } = payload;
    dragHandle.setAttribute("aria-label", labels.dragHandle);
    resizeHandle.setAttribute("aria-label", labels.resizeHandle);

    const activeGenRunning =
      payload.generationStatus.state === "extracting" ||
      payload.generationStatus.state === "downloading" ||
      payload.generationStatus.state === "generating";
    // Nothing runs while the speech model is asked for.
    const activeTrRunning =
      payload.generationStatus.state !== "needs_consent" &&
      (payload.translationStatus.state === "detecting" ||
        payload.translationStatus.state === "downloading" ||
        payload.translationStatus.state === "translating");
    const activeProg = activeGenRunning
      ? payload.generationStatus.progress
      : activeTrRunning
        ? payload.translationStatus.progress
        : undefined;
    const showProgressBar = activeGenRunning || activeTrRunning;
    progressTrack.classList.toggle("active", showProgressBar);
    if (showProgressBar) {
      const progressLabel = activeGenRunning
        ? payload.generationStatus.progressText || labels.generatingSubtitles
        : payload.translationStatus.progressText || labels.translating;
      progressTrack.title = progressLabel;
      progressTrack.setAttribute("aria-label", progressLabel);
      progressTrack.setAttribute("aria-valuetext", progressLabel);
      const pct = activeProg?.percent;
      if (typeof pct === "number" && Number.isFinite(pct)) {
        progressFill.classList.remove("indeterminate");
        progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        progressTrack.setAttribute("aria-valuenow", String(pct));
      } else {
        progressFill.classList.add("indeterminate");
        progressFill.style.width = "";
        progressTrack.removeAttribute("aria-valuenow");
      }
    } else {
      progressFill.classList.remove("indeterminate");
      progressFill.style.width = "0%";
      progressTrack.removeAttribute("title");
      progressTrack.removeAttribute("aria-label");
      progressTrack.removeAttribute("aria-valuetext");
      progressTrack.removeAttribute("aria-valuenow");
    }
    const isBusy = activeGenRunning || activeTrRunning;
    const translated = payload.view === "translated";
    translateBtn.setAttribute(
      "aria-label",
      translated ? labels.originalTab : labels.translationTab,
    );
    translateBtn.setAttribute(
      "aria-pressed",
      String(translated && payload.hasOriginalTrack),
    );
    translateBtn.setAttribute(
      "data-active",
      String(translated && payload.hasOriginalTrack),
    );
    // Without subtitles, the button in the middle makes them.
    translateBtn.style.display = payload.hasOriginalTrack ? "" : "none";

    // Resume/retry is distinct from changing the displayed language.
    const canRetry =
      payload.hasOriginalTrack &&
      !payload.sameLanguage &&
      payload.translationStatus.state !== "needs_consent" &&
      (payload.translationStatus.state === "error" ||
        Boolean(payload.translationIncomplete));
    resumeBtn.setAttribute(
      "aria-label",
      payload.canResume ? labels.resume : labels.translate,
    );
    resumeBtn.style.display =
      (payload.canResume || canRetry) && !isBusy ? "" : "none";

    const sources = payload.sources ?? [];
    if (!sources.some(({ id }) => id === chosenMediaId)) chosenMediaId = "";
    const shownSource = chosenMediaId || payload.selectedSourceId || "";
    const offersOther = sources.some(({ id }) => id !== shownSource);
    sourceField.style.display =
      !isBusy && (offersOther || chosenMediaId) ? "inline-flex" : "none";
    sourceSelect.setAttribute("aria-label", labels.chooseSource);
    const isListed = sources.some(({ id }) => id === shownSource);
    populateSelect(
      sourceSelect,
      [
        ...(isListed ? [] : [{ value: "", text: labels.chooseSource }]),
        ...sources.map(({ id, label }) => ({ value: id, text: label })),
      ],
      isListed ? shownSource : "",
    );

    closeBtn.setAttribute("aria-label", labels.close);

    srcSelect.setAttribute("aria-label", labels.sourceLanguage);
    tgtSelect.setAttribute("aria-label", labels.targetLanguage);
    playerSelect.setAttribute("aria-label", labels.videoPlayer);

    const detectedOption = payload.detectedSourceLanguage
      ? payload.languageOptions.find(
          (o) => o.code === payload.detectedSourceLanguage,
        )
      : undefined;
    const autoText = detectedOption
      ? `${labels.autoLanguage} (${detectedOption.label})`
      : labels.autoLanguage;

    populateSelect(
      srcSelect,
      [
        { value: "", text: autoText },
        ...payload.languageOptions.map((o) => ({
          value: o.code,
          text: o.label,
        })),
      ],
      payload.sourceLanguage,
    );

    populateSelect(
      tgtSelect,
      payload.languageOptions.map((o) => ({ value: o.code, text: o.label })),
      payload.targetLanguage,
    );
    const shortLanguage = (code: string) =>
      payload.languageOptions.find((o) => o.code === code)?.short ??
      (code.toUpperCase() || labels.autoLanguage);
    srcShortLabel.textContent = payload.sourceLanguage
      ? shortLanguage(payload.sourceLanguage)
      : payload.detectedSourceLanguage
        ? `${labels.autoLanguage} (${shortLanguage(payload.detectedSourceLanguage)})`
        : labels.autoLanguage;
    tgtShortLabel.textContent = shortLanguage(payload.targetLanguage);

    if (payload.showPlayerSelector && payload.players.length > 1) {
      playerField.style.display = "inline-flex";
      populateSelect(
        playerSelect,
        payload.players.map((p, idx) => ({
          value: p.id,
          text: `${labels.videoPlayer} ${idx + 1}${p.detail ?? ""}`,
        })),
        payload.playerId ?? "",
      );
      playerShortLabel.textContent = `${labels.videoPlayer} ${Math.max(1, payload.players.findIndex((p) => p.id === payload.playerId) + 1)}`;
    } else {
      playerField.style.display = "none";
    }
    refreshTooltip();
  };

  const changeView = (view: "original" | "translated") => {
    inlineNotice = null;
    payload = { ...payload, view, viewChosen: true };
    syncControls();
    renderSubtitle();
    if (nativeTrackActive) syncNativeTrack();
    void send({ type: "PANEL_SET_VIEW", view }).catch(() => undefined);
  };

  srcSelect.addEventListener("change", () => {
    inlineNotice = null;
    const nextSource = srcSelect.value;
    payload = { ...payload, sourceLanguage: nextSource };
    void send({
      type: "PANEL_SET_LANGUAGES",
      sourceLanguage: nextSource,
      targetLanguage: payload.targetLanguage,
      targetManual: false,
    }).catch(() => undefined);
  });

  tgtSelect.addEventListener("change", () => {
    inlineNotice = null;
    const nextTarget = tgtSelect.value;
    payload = { ...payload, targetLanguage: nextTarget };
    void send({
      type: "PANEL_SET_LANGUAGES",
      sourceLanguage: payload.sourceLanguage,
      targetLanguage: nextTarget,
      targetManual: true,
    }).catch(() => undefined);
  });

  playerSelect.addEventListener("change", () => {
    const nextPlayerId = playerSelect.value;
    payload = {
      ...payload,
      playerId: nextPlayerId,
      originalCues: [],
      translatedCues: [],
      hasOriginalTrack: false,
      hasOriginalTiming: false,
      hasTranslatedTrack: false,
    };
    recomputeMaxCueDurations();
    bindVideo(nextPlayerId);
    syncControls();
    renderSubtitle();
    void send({
      type: "PANEL_SELECT_PLAYER",
      playerId: nextPlayerId,
    }).catch(() => undefined);
  });

  /** Asks the service worker, and shows why if it could not be done. */
  const request = (message: Record<string, unknown>) => {
    inlineNotice = null;
    renderSubtitle();
    void send(message)
      .then((reply) => {
        const res = reply as { ok?: boolean; error?: string } | undefined;
        // An outdated panel is about to be closed and has nothing to say.
        if (!res?.ok && res?.error && res.error !== "stalePanel") {
          inlineNotice = res.error;
          renderSubtitle();
        }
      })
      .catch(() => undefined);
  };

  const startFromPanel = () => {
    if (!payload.canGenerateAudio) return;
    request({
      type: "PANEL_REQUEST_TRANSLATE",
      ...(chosenMediaId ? { resourceId: chosenMediaId } : {}),
    });
  };

  // These download or fetch, so a click made by the page itself does nothing.
  sourceSelect.addEventListener("change", (event) => {
    const source = payload.sources?.find(({ id }) => id === sourceSelect.value);
    if (!event.isTrusted || !source) return;
    if (source.kind === "media") {
      chosenMediaId = source.id;
      syncControls();
    } else {
      request({
        type: "PANEL_SELECT_SOURCE",
        kind: source.kind,
        id: source.id,
      });
    }
  });
  resumeBtn.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    request({
      type: "PANEL_REQUEST_TRANSLATE",
      ...(payload.canResume ? { resume: true } : {}),
    });
  });
  statusBtn.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    if (statusBtnStarts) startFromPanel();
    else request({ type: "PANEL_OPEN_POPUP" });
  });
  downloadBtn.addEventListener("click", (event) => {
    if (event.isTrusted) request({ type: "PANEL_DOWNLOAD_MODEL" });
  });

  translateBtn.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    changeView(payload.view === "translated" ? "original" : "translated");
  });

  const stop = (notifyUserClose = false) => {
    if (destroyed) return;
    destroyed = true;
    detachVideo();
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    hostObserver.disconnect();
    window.clearTimeout(handoverTimer);
    window.removeEventListener("resize", applyPosition);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("focus", onFocus);
    window.clearTimeout(focusTimer);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    document.removeEventListener("webkitfullscreenchange", onFullscreenChange);
    document.removeEventListener(RETIRE_EVENT, onRetire);
    host.remove();
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // FrilSub was updated or removed meanwhile.
    }
    if (scope.__frilsubFloatingPanel?.stop === stop) {
      delete scope.__frilsubFloatingPanel;
    }
    if (notifyUserClose) {
      void send({ type: "PANEL_CLOSED_BY_USER" }).catch(() => undefined);
    }
  };

  closeBtn.addEventListener("click", () => stop(true));

  const onPageHide = () => stop(false);
  // The page can send this too, so a panel that still works ignores it.
  const onRetire = () => {
    if (!isExtensionAlive()) stop(false);
  };

  const update = (nextPayload: FloatingPanelPayload): boolean => {
    if (
      destroyed ||
      location.origin !== hostOrigin(nextPayload) ||
      nextPayload.hostFrameId !== payload.hostFrameId
    ) {
      return false;
    }
    if (
      nextPayload.panelClosedEpoch < payload.panelClosedEpoch ||
      (nextPayload.tabRevision === payload.tabRevision &&
        nextPayload.handover < payload.handover)
    ) {
      return false;
    }
    payload = nextPayload;
    // The service worker took the panel back from the frame. The user may have
    // moved it there.
    const isBack =
      mayHaveFramePanel &&
      payload.hostFrameId === 0 &&
      (handover === "returning"
        ? payload.handover >= handoverId
        : payload.handover > handoverId);
    if (isBack) {
      handover = "none";
      mayHaveFramePanel = false;
      handoverId = payload.handover;
      window.clearTimeout(handoverTimer);
      restoreSavedLayout();
    }
    inlineNotice = null;
    recomputeMaxCueDurations();
    const bound = boundVideo;
    bindVideo(payload.playerId);
    if (bound === boundVideo && remote?.isQuiet()) watchRemotePlayer();
    syncControls();
    renderSubtitle();
    if (nativeTrackActive) syncNativeTrack();
    syncFullscreenPresentation();
    return true;
  };

  const onMessage = (
    msg: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (sender.id !== chrome.runtime.id || typeof msg !== "object" || !msg) {
      return;
    }
    const typed = msg as {
      type?: string;
      payload?: FloatingPanelPayload;
      keepFrameIds?: readonly number[];
    };
    if (
      typed.type === "STOP_FRILSUB_OVERLAY" ||
      typed.type === "STOP_FRILSUB_PANEL"
    ) {
      if (typed.keepFrameIds?.includes(payload.hostFrameId)) return;
      stop(false);
      sendResponse({ ok: true });
    } else if (typed.type === "UPDATE_FRILSUB_PANEL" && typed.payload) {
      sendResponse({ ok: update(typed.payload) });
    } else if (typed.type === "FRILSUB_PANEL_CLOCK") {
      const report = msg as {
        playerId?: unknown;
        event?: unknown;
        clock?: PanelClock;
      };
      const current = remote;
      const ok = Boolean(
        !destroyed &&
          current &&
          boundVideo === current.media &&
          report.playerId === current.playerId &&
          typeof report.event === "string" &&
          report.clock,
      );
      if (ok && current && report.clock) {
        current.receive(report.event as string, report.clock);
      }
      sendResponse({ ok });
    } else if (
      typed.type === "GET_FRILSUB_OVERLAY" ||
      typed.type === "GET_FRILSUB_PANEL"
    ) {
      sendResponse({
        open: true,
        playerId: payload.playerId,
        view: payload.view,
        tabRevision: payload.tabRevision,
        panelClosedEpoch: payload.panelClosedEpoch,
      });
    }
  };

  // When the previously selected <video> disappears from DOM, clear stale cues
  // and notify background without silently binding to an unrelated video.
  // Some pages take it away only while they are not in focus.
  const checkVideoIsThere = () => {
    if (boundVideo && !boundVideo.isConnected && document.hasFocus()) {
      detachVideo();
      clearSubtitlesForVideoReplacement();
    }
  };
  const mutationObserver = new MutationObserver(() => {
    checkVideoIsThere();
    // Its container was taken away, not just the panel.
    if (!destroyed && !host.isConnected) syncFullscreenPresentation();
  });
  let focusTimer: number | undefined;
  const onFocus = () => {
    window.clearTimeout(focusTimer);
    focusTimer = window.setTimeout(checkVideoIsThere, 2_500);
  };

  const resizeObserver = new ResizeObserver(() => {
    if (!destroyed && !resizing) applyPosition();
  });

  try {
    mountHost();
    bindVideo(payload.playerId);
    syncControls();
    renderSubtitle();
    syncFullscreenPresentation();
    applyPosition();
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    resizeObserver.observe(panel);
    window.addEventListener("resize", applyPosition);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("focus", onFocus);
    document.addEventListener(RETIRE_EVENT, onRetire);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    chrome.runtime.onMessage.addListener(onMessage);
    scope.__frilsubFloatingPanel = {
      stop,
      update,
      getStatus: () => ({
        open: true,
        playerId: payload.playerId,
        view: payload.view,
        tabRevision: payload.tabRevision,
        panelClosedEpoch: payload.panelClosedEpoch,
        hostFrameId: payload.hostFrameId,
      }),
    };
    return true;
  } catch {
    stop(false);
    return false;
  }
}

export async function openOrUpdateFloatingPanel(
  tabId: number,
  payload: FloatingPanelPayload,
): Promise<boolean> {
  await assertPlayerAccess(tabId, payload.origin);
  const frameOrigin = webOrigin(payload.frameOrigin);
  const frameId = payload.frameId;
  if (
    frameOrigin !== payload.frameOrigin ||
    !Number.isSafeInteger(frameId) ||
    frameId < 0 ||
    (frameId === 0 && frameOrigin !== payload.origin) ||
    (frameOrigin !== payload.origin && !(await hasHostAccess(frameOrigin))) ||
    (payload.hostFrameId !== 0 && payload.hostFrameId !== frameId)
  ) {
    throw new Error("permissionDenied");
  }
  const hostFrameId = payload.hostFrameId;
  const updated = (await chrome.tabs
    .sendMessage(
      tabId,
      { type: "UPDATE_FRILSUB_PANEL", payload },
      { frameId: hostFrameId },
    )
    .catch(() => null)) as { ok?: boolean } | null;
  if (updated?.ok) return true;

  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [hostFrameId] },
    func: mountFloatingSubtitlePanel,
    args: [payload],
  });
  try {
    await assertPlayerAccess(tabId, payload.origin);
  } catch (error) {
    await stopVideoOverlay(tabId, hostFrameId);
    throw error;
  }
  return result[0]?.result === true;
}

export async function pushFloatingPanelUpdate(
  tabId: number,
  payload: FloatingPanelPayload,
): Promise<boolean> {
  const response = (await chrome.tabs
    .sendMessage(
      tabId,
      { type: "UPDATE_FRILSUB_PANEL", payload },
      { frameId: payload.hostFrameId },
    )
    .catch(() => null)) as { ok?: boolean } | null;
  return response?.ok === true;
}

export async function getFloatingPanelStatus(
  tabId: number,
  frameId = 0,
): Promise<{
  open: boolean;
  playerId: string | null;
  view?: SubtitleViewMode;
  panelClosedEpoch?: number;
}> {
  const response = (await chrome.tabs
    .sendMessage(tabId, { type: "GET_FRILSUB_PANEL" }, { frameId })
    .catch(() => null)) as {
    open?: boolean;
    playerId?: string | null;
    view?: SubtitleViewMode;
    panelClosedEpoch?: number;
  } | null;
  if (!response?.open) return { open: false, playerId: null };
  return {
    open: true,
    playerId: response.playerId ?? null,
    ...(response.view ? { view: response.view } : {}),
    ...(response.panelClosedEpoch !== undefined
      ? { panelClosedEpoch: response.panelClosedEpoch }
      : {}),
  };
}

/**
 * The panel of a player in `playerFrameId`: shown by the page itself, or by
 * that frame while it is fullscreen.
 */
export async function findFloatingPanel(
  tabId: number,
  playerFrameId: number,
): ReturnType<typeof getFloatingPanelStatus> {
  const onPage = await getFloatingPanelStatus(tabId, 0);
  if (onPage.open || playerFrameId === 0) return onPage;
  return getFloatingPanelStatus(tabId, playerFrameId);
}

/**
 * Closes every panel in the tab but those of `keepFrameIds`. The broadcast also
 * reaches frames FrilSub no longer lists; `frameIds` are waited for.
 */
export async function stopOtherPanels(
  tabId: number,
  keepFrameIds: readonly number[],
  frameIds: Iterable<number>,
) {
  const message = { type: "STOP_FRILSUB_PANEL", keepFrameIds };
  await Promise.all([
    chrome.tabs.sendMessage(tabId, message).catch(() => undefined),
    ...[...new Set(frameIds)]
      .filter((frameId) => !keepFrameIds.includes(frameId))
      .map((frameId) => stopVideoOverlay(tabId, frameId)),
  ]);
}

export async function stopVideoOverlay(tabId: number, frameId?: number) {
  const message = { type: "STOP_FRILSUB_PANEL" } as const;
  if (frameId === undefined) {
    await chrome.tabs.sendMessage(tabId, message).catch(() => undefined);
    return;
  }
  await chrome.tabs
    .sendMessage(tabId, message, { frameId })
    .catch(() => undefined);
}
