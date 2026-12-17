import type { SubtitleTrack } from "../../types/subtitle";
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
}

export type PanelEmptyHintKind =
  | "detection_off"
  | "can_generate"
  | "unsupported_stream"
  | "no_subtitles";

export interface FloatingPanelLabels {
  readonly dragHandle: string;
  readonly resizeHandle: string;
  readonly originalTab: string;
  readonly translationTab: string;
  readonly languageSettings: string;
  readonly translate: string;
  readonly generateAndTranslate: string;
  readonly translating: string;
  readonly cancelJob: string;
  readonly close: string;
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly autoLanguage: string;
  readonly fontSize: string;
  readonly decreaseFontSize: string;
  readonly increaseFontSize: string;
  readonly videoPlayer: string;
  readonly hintDetectionOff: string;
  readonly hintCanGenerate: string;
  readonly hintUnsupportedStream: string;
  readonly hintNoSubtitles: string;
  readonly notTranslatedYet: string;
  readonly consentNeededInTab: string;
  readonly untimedSubtitlesHint: string;
  readonly generatingSubtitles: string;
}

export interface FloatingPanelPayload {
  readonly origin: string;
  readonly frameId: number;
  readonly frameOrigin: string;
  readonly tabRevision: number;
  readonly panelClosedEpoch: number;
  readonly playerId: string | null;
  readonly players: readonly Pick<
    VideoPlayer,
    "id" | "width" | "height" | "duration" | "frameId" | "frameOrigin"
  >[];
  readonly view: SubtitleViewMode;
  readonly originalCues: readonly OverlayCue[];
  readonly translatedCues: readonly OverlayCue[];
  readonly hasOriginalTrack: boolean;
  readonly hasOriginalTiming: boolean;
  readonly hasTranslatedTrack: boolean;
  readonly canGenerateAudio?: boolean;
  readonly primaryActionKind?: "translate" | "generate" | "none";
  readonly emptyHintKind: PanelEmptyHintKind;
  readonly trackLabel: string;
  readonly sourceLanguage: string;
  readonly detectedSourceLanguage: string;
  readonly targetLanguage: string;
  readonly languageOptions: readonly FloatingPanelLanguageOption[];
  readonly translationStatus: PanelTranslationStatus;
  readonly generationStatus: PanelGenerationStatus;
  readonly errorMessage?: string;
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
      return null;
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

interface FloatingPanelController {
  readonly stop: (notifyUserClose?: boolean) => void;
  readonly update: (nextPayload: FloatingPanelPayload) => boolean;
  readonly getStatus: () => {
    open: true;
    playerId: string | null;
    view: SubtitleViewMode;
    tabRevision: number;
    panelClosedEpoch: number;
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
  if (location.origin !== initialPayload.frameOrigin) return false;

  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: { ids: WeakMap<HTMLVideoElement, string> };
    __frilsubFloatingPanel?: FloatingPanelController;
    __frilsubNativeTracks?: WeakMap<HTMLVideoElement, Map<string, TextTrack>>;
  };

  if (scope.__frilsubFloatingPanel) {
    return scope.__frilsubFloatingPanel.update(initialPayload);
  }

  const HOST_ATTR = "data-frilsub-floating-panel";
  const MARGIN = 8;
  const KEYBOARD_STEP = 16;
  const KEYBOARD_STEP_LARGE = 48;
  const MIN_W = 280;
  const MAX_W = 760;
  const DEFAULT_W = 420;
  const MIN_H = 92;
  const MAX_H = 420;
  const MIN_FONT = 12;
  const MAX_FONT = 28;
  const DEFAULT_FONT = 16;
  const MIN_FONT_OFFSET = -6;
  const MAX_FONT_OFFSET = 10;
  const POPOVER_W = 244;

  const computeFontSize = (
    w: number,
    h: number | undefined,
    offset: number,
  ): number => {
    const clampedW = Math.min(MAX_W, Math.max(MIN_W, w));
    const widthBase =
      clampedW >= DEFAULT_W
        ? DEFAULT_FONT + ((clampedW - DEFAULT_W) / (MAX_W - DEFAULT_W)) * 8
        : DEFAULT_FONT + ((clampedW - DEFAULT_W) / (DEFAULT_W - MIN_W)) * 3;
    let base = widthBase;
    if (typeof h === "number" && Number.isFinite(h) && h > 0) {
      const clampedH = Math.min(MAX_H, Math.max(MIN_H, h));
      const heightBase = Math.min(
        24,
        Math.max(13, DEFAULT_FONT + ((clampedH - 120) / 260) * 7),
      );
      base = widthBase * 0.72 + heightBase * 0.28;
      if (clampedH < 120) {
        const maxFit = Math.max(MIN_FONT, Math.floor((clampedH - 36) * 0.36));
        base = Math.min(base, maxFit);
      }
    }
    const clampedOffset = Math.min(
      MAX_FONT_OFFSET,
      Math.max(MIN_FONT_OFFSET, Math.round(offset)),
    );
    return Math.min(
      MAX_FONT,
      Math.max(MIN_FONT, Math.round(base) + clampedOffset),
    );
  };

  let payload: FloatingPanelPayload = initialPayload;
  let popoverOpen = false;
  let inlineNotice: string | null = null;
  let rafId: number | null = null;
  let boundVideo: HTMLVideoElement | null = null;
  let boundVideoSrc = "";
  let nativeTrackActive = false;
  let nativeTrack: TextTrack | null = null;
  const nativeCueMap = new Map<string, VTTCue>();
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
  let fontSizeOffset =
    typeof payload.position.fontSizeOffset === "number" &&
    Number.isFinite(payload.position.fontSizeOffset)
      ? Math.min(
          MAX_FONT_OFFSET,
          Math.max(
            MIN_FONT_OFFSET,
            Math.round(payload.position.fontSizeOffset),
          ),
        )
      : typeof payload.position.fontSize === "number" &&
          Number.isFinite(payload.position.fontSize)
        ? Math.min(
            MAX_FONT_OFFSET,
            Math.max(
              MIN_FONT_OFFSET,
              Math.round(payload.position.fontSize - DEFAULT_FONT),
            ),
          )
        : 0;
  let panelFontSize = computeFontSize(panelWidth, panelHeight, fontSizeOffset);
  let destroyed = false;

  // Performance caches: avoid redundant DOM mutations & full-array scans per frame.
  let maxOriginalDurMs = 0;
  let maxTranslatedDurMs = 0;
  let lastRenderedSubtitle = "\u0000";
  let lastRenderedStatus = "\u0000";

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

  for (const stale of Array.from(document.querySelectorAll(`[${HOST_ATTR}]`))) {
    stale.remove();
  }

  const host = document.createElement("div");
  host.setAttribute(HOST_ATTR, "true");
  host.style.position = "fixed";
  host.style.left = "0";
  host.style.top = "0";
  host.style.zIndex = "2147483647";
  host.style.pointerEvents = "none";
  host.style.margin = "0";
  host.style.padding = "0";
  host.style.border = "0";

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
      max-width: min(760px, calc(100vw - 16px));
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
    .bar {
      display: flex;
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
    .drag-handle:focus-visible, .tab:focus-visible, .icon-btn:focus-visible, .resize-handle:focus-visible, .step-btn:focus-visible, select:focus-visible {
      outline: 2px solid #1186ce;
      outline-offset: 1px;
    }
    .tabs {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      margin-right: auto;
    }
    .tab {
      border: 0;
      background: transparent;
      color: #a3a3a3;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      padding: 3px 8px;
      border-radius: 5px;
      cursor: pointer;
      white-space: nowrap;
    }
    @media (prefers-color-scheme: light) {
      .tab, .drag-handle, .icon-btn {
        color: #737373;
      }
    }
    .tab[aria-selected="true"] {
      color: #38a3e6;
      font-weight: 600;
      background: transparent;
    }
    @media (prefers-color-scheme: light) {
      .tab[aria-selected="true"] {
        color: #1186ce;
        background: transparent;
      }
    }
    .tab:disabled {
      opacity: 0.45;
      cursor: not-allowed;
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
    }
    .icon-btn[aria-expanded="true"], .icon-btn[data-active="true"] {
      color: #38a3e6;
      background: transparent;
    }
    @media (prefers-color-scheme: light) {
      .icon-btn[aria-expanded="true"], .icon-btn[data-active="true"] {
        color: #1186ce;
      }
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
    .stepper {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .step-btn {
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 4px;
      cursor: pointer;
    }
    .step-btn:hover:not(:disabled) {
      border-color: #1186ce;
      color: #38a3e6;
    }
    .step-btn:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    .step-val {
      min-width: 34px;
      text-align: center;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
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
    .popover {
      pointer-events: auto;
      position: fixed;
      display: none;
      width: 244px;
      max-width: calc(100vw - 16px);
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(23, 23, 23, 0.96);
      color: #f5f5f5;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      gap: 6px;
      flex-direction: column;
      font-size: 12px;
      line-height: 1.35;
      user-select: none;
      z-index: 2;
    }
    @media (prefers-color-scheme: light) {
      .popover {
        background: rgba(255, 255, 255, 0.98);
        color: #171717;
        border-color: rgba(23, 23, 23, 0.14);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
      }
    }
    .popover.open {
      display: flex;
    }
    .field {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 24px;
    }
    .field label {
      font-size: 11px;
      color: #a3a3a3;
      white-space: nowrap;
      flex: 0 0 auto;
    }
    @media (prefers-color-scheme: light) {
      .field label {
        color: #737373;
      }
    }
    .field select {
      width: 142px;
      max-width: 142px;
      min-width: 0;
      flex: 0 0 auto;
      font: inherit;
      font-size: 12px;
      padding: 3px 6px;
      border-radius: 5px;
      border: 1px solid rgba(128, 128, 128, 0.35);
      background: #262626;
      color: #f5f5f5;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    @media (prefers-color-scheme: light) {
      .field select {
        background: #f5f5f5;
        color: #171717;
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

  const tabs = document.createElement("div");
  tabs.className = "tabs";
  tabs.setAttribute("role", "tablist");

  const originalTab = document.createElement("button");
  originalTab.type = "button";
  originalTab.className = "tab";
  originalTab.setAttribute("role", "tab");

  const translationTab = document.createElement("button");
  translationTab.type = "button";
  translationTab.className = "tab";
  translationTab.setAttribute("role", "tab");

  tabs.append(originalTab, translationTab);

  const actions = document.createElement("div");
  actions.className = "actions";

  const languageBtn = document.createElement("button");
  languageBtn.type = "button";
  languageBtn.className = "icon-btn";
  languageBtn.setAttribute("aria-expanded", "false");
  languageBtn.append(
    createSvg([
      "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z",
      "M2 12h20",
      "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z",
    ]),
  );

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

  actions.append(languageBtn, translateBtn, closeBtn);
  bar.append(dragHandle, tabs, actions);

  const popover = document.createElement("div");
  popover.className = "popover";
  popover.setAttribute("role", "dialog");

  const srcField = document.createElement("div");
  srcField.className = "field";
  const srcLabel = document.createElement("label");
  srcLabel.htmlFor = "frilsub-panel-src";
  const srcSelect = document.createElement("select");
  srcSelect.id = "frilsub-panel-src";
  srcField.append(srcLabel, srcSelect);

  const tgtField = document.createElement("div");
  tgtField.className = "field";
  const tgtLabel = document.createElement("label");
  tgtLabel.htmlFor = "frilsub-panel-tgt";
  const tgtSelect = document.createElement("select");
  tgtSelect.id = "frilsub-panel-tgt";
  tgtField.append(tgtLabel, tgtSelect);

  const fontField = document.createElement("div");
  fontField.className = "field";
  const fontLabel = document.createElement("label");
  const fontStepper = document.createElement("div");
  fontStepper.className = "stepper";
  const fontDecBtn = document.createElement("button");
  fontDecBtn.type = "button";
  fontDecBtn.className = "step-btn";
  fontDecBtn.textContent = "A-";
  const fontValEl = document.createElement("span");
  fontValEl.className = "step-val";
  const fontIncBtn = document.createElement("button");
  fontIncBtn.type = "button";
  fontIncBtn.className = "step-btn";
  fontIncBtn.textContent = "A+";
  fontStepper.append(fontDecBtn, fontValEl, fontIncBtn);
  fontField.append(fontLabel, fontStepper);

  const playerField = document.createElement("div");
  playerField.className = "field";
  const playerLabel = document.createElement("label");
  playerLabel.htmlFor = "frilsub-panel-player";
  const playerSelect = document.createElement("select");
  playerSelect.id = "frilsub-panel-player";
  playerField.append(playerLabel, playerSelect);

  popover.append(srcField, tgtField, fontField, playerField);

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
  const statusEl = document.createElement("p");
  statusEl.className = "subtitle-status";
  statusEl.setAttribute("role", "status");
  const resizeHandle = document.createElement("button");
  resizeHandle.type = "button";
  resizeHandle.className = "resize-handle";
  resizeHandle.append(createSvg(["M21 15 15 21", "M21 9 9 21"], 11));
  body.append(subtitleTextEl, statusEl, resizeHandle);

  panel.append(bar, progressTrack, body);
  shadow.append(panel, popover);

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
    popover.addEventListener(evt, stopBubble);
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

  const getMountContainer = (): Element => {
    const fsEl = document.fullscreenElement;
    if (fsEl && fsEl !== boundVideo && fsEl instanceof HTMLElement) {
      return fsEl;
    }
    return document.documentElement;
  };

  const getViewportDims = () => {
    const container = getMountContainer();
    const vw =
      container === document.documentElement
        ? window.innerWidth || document.documentElement.clientWidth || 640
        : (container as HTMLElement).clientWidth || window.innerWidth;
    const vh =
      container === document.documentElement
        ? window.innerHeight || document.documentElement.clientHeight || 480
        : (container as HTMLElement).clientHeight || window.innerHeight;
    return { vw, vh };
  };

  const positionPopover = () => {
    if (!popoverOpen) return;
    const { vw, vh } = getViewportDims();
    const popW = Math.min(
      POPOVER_W,
      Math.max(180, Math.floor(vw - MARGIN * 2)),
    );
    popover.style.width = `${popW}px`;
    const panelRect = panel.getBoundingClientRect();
    const btnRect = languageBtn.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const popH = popRect.height || 124;

    const maxLeft = Math.max(MARGIN, vw - popW - MARGIN);
    const preferredLeft =
      btnRect.right > 0 ? btnRect.right - popW : panelRect.right - popW;
    const left = Math.round(Math.min(maxLeft, Math.max(MARGIN, preferredLeft)));

    const maxTop = Math.max(MARGIN, vh - popH - MARGIN);
    let top: number;
    const spaceAbove = panelRect.top - popH - 6;
    const spaceBelow = vh - (panelRect.bottom + 6 + popH) - MARGIN;
    if (spaceAbove >= MARGIN && (panelRect.top > vh * 0.45 || spaceBelow < 0)) {
      top = spaceAbove;
    } else if (spaceBelow >= 0) {
      top = panelRect.bottom + 6;
    } else {
      top = btnRect.bottom + 6;
    }
    popover.style.left = `${left}px`;
    popover.style.top = `${Math.round(Math.min(maxTop, Math.max(MARGIN, top)))}px`;
  };

  const closePopover = (restoreFocus = false) => {
    if (!popoverOpen) return;
    popoverOpen = false;
    popover.classList.remove("open");
    languageBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      languageBtn.focus();
    }
  };

  const applyDimensions = () => {
    const { vw, vh } = getViewportDims();
    const maxAllowedW = Math.max(
      MIN_W,
      Math.min(MAX_W, Math.floor(vw - MARGIN * 2)),
    );
    panelWidth = Math.min(maxAllowedW, Math.max(MIN_W, panelWidth));
    panel.style.width = `${panelWidth}px`;
    if (panelHeight !== undefined) {
      const maxAllowedH = Math.max(
        MIN_H,
        Math.min(MAX_H, Math.floor(vh * 0.65)),
      );
      panelHeight = Math.min(maxAllowedH, Math.max(MIN_H, panelHeight));
      panel.style.height = `${panelHeight}px`;
    } else {
      panel.style.height = "";
    }
    panelFontSize = computeFontSize(panelWidth, panelHeight, fontSizeOffset);
    subtitleTextEl.style.fontSize = `${panelFontSize}px`;
    subtitleTextEl.style.lineHeight = panelFontSize >= 22 ? "1.35" : "1.45";
    body.style.padding =
      panelWidth >= 560 ? "12px 20px 14px" : "10px 16px 12px";
    fontValEl.textContent = `${panelFontSize}px`;
    fontDecBtn.disabled =
      fontSizeOffset <= MIN_FONT_OFFSET || panelFontSize <= MIN_FONT;
    fontIncBtn.disabled =
      fontSizeOffset >= MAX_FONT_OFFSET || panelFontSize >= MAX_FONT;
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
    if (popoverOpen) positionPopover();
  };

  const persistPosition = () => {
    void chrome.runtime
      .sendMessage({
        type: "PANEL_SET_POSITION",
        position: {
          xRatio: posXRatio,
          yRatio: posYRatio,
          width: panelWidth,
          ...(panelHeight !== undefined ? { height: panelHeight } : {}),
          fontSize: panelFontSize,
          fontSizeOffset,
        },
      })
      .catch(() => undefined);
  };

  const moveByDelta = (dx: number, dy: number, persist: boolean) => {
    const rect = panel.getBoundingClientRect();
    const container = getMountContainer();
    const vw =
      container === document.documentElement
        ? window.innerWidth || document.documentElement.clientWidth || 640
        : (container as HTMLElement).clientWidth || window.innerWidth;
    const vh =
      container === document.documentElement
        ? window.innerHeight || document.documentElement.clientHeight || 480
        : (container as HTMLElement).clientHeight || window.innerHeight;
    const maxLeft = Math.max(MARGIN, vw - rect.width - MARGIN);
    const maxTop = Math.max(MARGIN, vh - rect.height - MARGIN);
    const nextLeft = Math.min(maxLeft, Math.max(MARGIN, rect.left + dx));
    const nextTop = Math.min(maxTop, Math.max(MARGIN, rect.top + dy));
    posXRatio =
      maxLeft > MARGIN ? (nextLeft - MARGIN) / (maxLeft - MARGIN) : 0.5;
    posYRatio = maxTop > MARGIN ? (nextTop - MARGIN) / (maxTop - MARGIN) : 0.86;
    panel.style.left = `${Math.round(nextLeft)}px`;
    panel.style.top = `${Math.round(nextTop)}px`;
    if (popoverOpen) positionPopover();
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
    if (popoverOpen) positionPopover();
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
      fontSizeOffset = 0;
      applyPosition();
      persistPosition();
    }
  });

  fontDecBtn.addEventListener("click", () => {
    fontSizeOffset = Math.max(MIN_FONT_OFFSET, fontSizeOffset - 2);
    applyPosition();
    persistPosition();
  });
  fontIncBtn.addEventListener("click", () => {
    fontSizeOffset = Math.min(MAX_FONT_OFFSET, fontSizeOffset + 2);
    applyPosition();
    persistPosition();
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
    nativeTrackActive = false;
  };

  const syncNativeTrack = () => {
    if (!nativeTrackActive || !boundVideo || typeof VTTCue !== "function") {
      return;
    }
    scope.__frilsubNativeTracks ??= new WeakMap<
      HTMLVideoElement,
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
    const encodeText = (text: string) =>
      text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const item of cues) {
      const key = `${item.startMs}:${item.endMs}:${item.text}`;
      nextKeys.add(key);
      if (!nativeCueMap.has(key)) {
        try {
          const cue = new VTTCue(
            item.startMs / 1000,
            item.endMs / 1000,
            encodeText(item.text),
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
    nativeTrack.mode = cues.length > 0 ? "showing" : "hidden";
  };

  const syncFullscreenPresentation = () => {
    const fsEl = document.fullscreenElement;
    const webkitFs = Boolean(
      boundVideo &&
        (
          boundVideo as HTMLVideoElement & {
            webkitDisplayingFullscreen?: boolean;
          }
        ).webkitDisplayingFullscreen,
    );
    const isNativeVideoFullscreen =
      (boundVideo !== null && fsEl === boundVideo) || webkitFs;

    if (isNativeVideoFullscreen) {
      closePopover();
      panel.classList.add("hidden");
      nativeTrackActive = true;
      syncNativeTrack();
      return;
    }

    if (nativeTrackActive) {
      clearNativeTrack();
    }
    panel.classList.remove("hidden");
    const targetContainer = getMountContainer();
    if (host.parentElement !== targetContainer) {
      targetContainer.append(host);
    }
    applyPosition();
  };

  const renderSubtitle = () => {
    if (destroyed) return;
    const cues = activeCuesForView();
    const timeMs =
      boundVideo && Number.isFinite(boundVideo.currentTime)
        ? Math.round(boundVideo.currentTime * 1000)
        : 0;
    const activeText = boundVideo
      ? lookupCueText(cues, timeMs, activeMaxDurForView())
      : "";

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
    if (inlineNotice) {
      statusText = inlineNotice;
    } else if (payload.errorMessage) {
      statusText = payload.errorMessage;
    } else if (
      payload.translationStatus.state === "needs_consent" ||
      payload.generationStatus.state === "needs_consent"
    ) {
      statusText = payload.labels.consentNeededInTab;
    } else if (!isProcessing) {
      if (!payload.hasOriginalTrack) {
        if (payload.emptyHintKind === "detection_off") {
          statusText = payload.labels.hintDetectionOff;
        } else if (payload.emptyHintKind === "can_generate") {
          statusText = payload.labels.hintCanGenerate;
        } else if (payload.emptyHintKind === "unsupported_stream") {
          statusText = payload.labels.hintUnsupportedStream;
        } else {
          statusText = payload.labels.hintNoSubtitles;
        }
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

  const onVideoSyncEvent = () => {
    renderSubtitle();
    if (boundVideo && !boundVideo.paused && !boundVideo.ended) {
      ensureRaf();
    } else {
      stopRaf();
    }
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
    void chrome.runtime
      .sendMessage({ type: "PANEL_VIDEO_REPLACED" })
      .catch(() => undefined);
  };

  const onVideoSourceReplaced = () => {
    if (!boundVideo) return;
    const nextSrc = boundVideo.currentSrc || boundVideo.src || "";
    if (boundVideoSrc && nextSrc && nextSrc !== boundVideoSrc) {
      boundVideoSrc = nextSrc;
      clearSubtitlesForVideoReplacement();
    } else if (!boundVideoSrc && nextSrc) {
      boundVideoSrc = nextSrc;
      void chrome.runtime
        .sendMessage({ type: "PANEL_VIDEO_REPLACED" })
        .catch(() => undefined);
    } else if (nextSrc) {
      boundVideoSrc = nextSrc;
    }
  };

  const onVideoSeeked = () => {
    onVideoSyncEvent();
    if (boundVideo && Number.isFinite(boundVideo.currentTime)) {
      void chrome.runtime
        .sendMessage({
          type: "PANEL_PLAYHEAD_SEEK",
          timeMs: Math.max(0, Math.round(boundVideo.currentTime * 1000)),
        })
        .catch(() => undefined);
    }
  };

  const detachVideo = () => {
    stopRaf();
    clearNativeTrack();
    if (!boundVideo) return;
    boundVideo.removeEventListener("timeupdate", onVideoSyncEvent);
    boundVideo.removeEventListener("seeking", onVideoSyncEvent);
    boundVideo.removeEventListener("seeked", onVideoSeeked);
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
    boundVideo = null;
    boundVideoSrc = "";
  };

  // Strictly resolve ONLY the requested playerId when specified; never silently
  // fall back to an unrelated video when an explicitly selected player is gone.
  const resolveVideoElement = (
    targetPlayerId: string | null,
  ): HTMLVideoElement | null => {
    const videos = Array.from(document.querySelectorAll("video"));
    if (targetPlayerId) {
      if (!scope.__frilsubPlayers?.ids) return null;
      return (
        videos.find(
          (el) => scope.__frilsubPlayers?.ids.get(el) === targetPlayerId,
        ) ?? null
      );
    }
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
    boundVideo.addEventListener("seeked", onVideoSeeked);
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
    dragHandle.title = labels.dragHandle;
    dragHandle.setAttribute("aria-label", labels.dragHandle);
    resizeHandle.title = labels.resizeHandle;
    resizeHandle.setAttribute("aria-label", labels.resizeHandle);
    fontLabel.textContent = labels.fontSize;
    fontDecBtn.title = labels.decreaseFontSize;
    fontDecBtn.setAttribute("aria-label", labels.decreaseFontSize);
    fontIncBtn.title = labels.increaseFontSize;
    fontIncBtn.setAttribute("aria-label", labels.increaseFontSize);

    const activeGenRunning =
      payload.generationStatus.state === "extracting" ||
      payload.generationStatus.state === "downloading" ||
      payload.generationStatus.state === "generating";
    const activeTrRunning =
      payload.translationStatus.state === "detecting" ||
      payload.translationStatus.state === "downloading" ||
      payload.translationStatus.state === "translating";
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
    originalTab.textContent = labels.originalTab;
    originalTab.setAttribute(
      "aria-selected",
      String(payload.view === "original"),
    );
    translationTab.textContent = labels.translationTab;
    translationTab.setAttribute(
      "aria-selected",
      String(payload.view === "translated"),
    );

    languageBtn.title = labels.languageSettings;
    languageBtn.setAttribute("aria-label", labels.languageSettings);
    languageBtn.setAttribute("aria-expanded", String(popoverOpen));
    popover.setAttribute("aria-label", labels.languageSettings);
    popover.classList.toggle("open", popoverOpen);

    const isBusy = activeGenRunning || activeTrRunning;
    const canTriggerPrimary =
      payload.hasOriginalTrack || Boolean(payload.canGenerateAudio);
    const primaryLabel = isBusy
      ? labels.cancelJob
      : payload.hasOriginalTrack
        ? labels.translate
        : labels.generateAndTranslate;
    translateBtn.title = primaryLabel;
    translateBtn.setAttribute("aria-label", primaryLabel);
    translateBtn.disabled = !isBusy && !canTriggerPrimary;
    translateBtn.setAttribute("data-active", String(isBusy));

    closeBtn.title = labels.close;
    closeBtn.setAttribute("aria-label", labels.close);

    srcLabel.textContent = labels.sourceLanguage;
    tgtLabel.textContent = labels.targetLanguage;
    playerLabel.textContent = labels.videoPlayer;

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

    if (payload.players.length > 1) {
      playerField.style.display = "flex";
      populateSelect(
        playerSelect,
        payload.players.map((p, idx) => ({
          value: p.id,
          text: `${idx + 1}. ${p.width}×${p.height}${p.duration ? ` (${Math.round(p.duration)}s)` : ""}`,
        })),
        payload.playerId ?? "",
      );
    } else {
      playerField.style.display = "none";
    }
  };

  originalTab.addEventListener("click", () => {
    inlineNotice = null;
    if (payload.view === "original") return;
    payload = { ...payload, view: "original" };
    syncControls();
    renderSubtitle();
    if (nativeTrackActive) syncNativeTrack();
    void chrome.runtime
      .sendMessage({ type: "PANEL_SET_VIEW", view: "original" })
      .catch(() => undefined);
  });

  translationTab.addEventListener("click", () => {
    inlineNotice = null;
    if (payload.view === "translated") return;
    payload = { ...payload, view: "translated" };
    syncControls();
    renderSubtitle();
    if (nativeTrackActive) syncNativeTrack();
    void chrome.runtime
      .sendMessage({ type: "PANEL_SET_VIEW", view: "translated" })
      .catch(() => undefined);
  });

  languageBtn.addEventListener("click", () => {
    popoverOpen = !popoverOpen;
    syncControls();
    if (popoverOpen) positionPopover();
  });

  const onDocumentPointerDown = (event: PointerEvent) => {
    if (!popoverOpen) return;
    const path =
      typeof event.composedPath === "function" ? event.composedPath() : [];
    if (!path.includes(popover) && !path.includes(languageBtn)) {
      closePopover();
    }
  };
  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (popoverOpen && event.key === "Escape") {
      event.preventDefault();
      closePopover(true);
    }
  };
  popover.addEventListener("keydown", (event: KeyboardEvent) => {
    if (popoverOpen && event.key === "Escape") {
      event.preventDefault();
      closePopover(true);
    }
  });
  panel.addEventListener("keydown", (event: KeyboardEvent) => {
    if (popoverOpen && event.key === "Escape") {
      event.preventDefault();
      closePopover(true);
    }
  });

  srcSelect.addEventListener("change", () => {
    inlineNotice = null;
    const nextSource = srcSelect.value;
    payload = { ...payload, sourceLanguage: nextSource };
    void chrome.runtime
      .sendMessage({
        type: "PANEL_SET_LANGUAGES",
        sourceLanguage: nextSource,
        targetLanguage: payload.targetLanguage,
        targetManual: false,
      })
      .catch(() => undefined);
  });

  tgtSelect.addEventListener("change", () => {
    inlineNotice = null;
    const nextTarget = tgtSelect.value;
    payload = { ...payload, targetLanguage: nextTarget };
    void chrome.runtime
      .sendMessage({
        type: "PANEL_SET_LANGUAGES",
        sourceLanguage: payload.sourceLanguage,
        targetLanguage: nextTarget,
        targetManual: true,
      })
      .catch(() => undefined);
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
    void chrome.runtime
      .sendMessage({
        type: "PANEL_SELECT_PLAYER",
        playerId: nextPlayerId,
      })
      .catch(() => undefined);
  });

  translateBtn.addEventListener("click", () => {
    const isBusy =
      payload.generationStatus.state === "extracting" ||
      payload.generationStatus.state === "downloading" ||
      payload.generationStatus.state === "generating" ||
      payload.translationStatus.state === "detecting" ||
      payload.translationStatus.state === "downloading" ||
      payload.translationStatus.state === "translating";
    if (isBusy) {
      void chrome.runtime
        .sendMessage({ type: "PANEL_CANCEL_JOB" })
        .catch(() => undefined);
      return;
    }
    if (!payload.hasOriginalTrack && !payload.canGenerateAudio) return;
    inlineNotice = null;
    void chrome.runtime
      .sendMessage({ type: "PANEL_REQUEST_TRANSLATE" })
      .then((res: { ok?: boolean; error?: string } | undefined) => {
        if (!res?.ok && res?.error) {
          inlineNotice = res.error;
          renderSubtitle();
        }
      })
      .catch(() => undefined);
  });

  const stop = (notifyUserClose = false) => {
    if (destroyed) return;
    destroyed = true;
    detachVideo();
    resizeObserver.disconnect();
    mutationObserver.disconnect();
    window.removeEventListener("resize", applyPosition);
    window.removeEventListener("pagehide", onPageHide);
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("keydown", onDocumentKeyDown, true);
    document.removeEventListener(
      "fullscreenchange",
      syncFullscreenPresentation,
    );
    document.removeEventListener(
      "webkitfullscreenchange",
      syncFullscreenPresentation,
    );
    chrome.runtime.onMessage.removeListener(onMessage);
    host.remove();
    if (scope.__frilsubFloatingPanel?.stop === stop) {
      delete scope.__frilsubFloatingPanel;
    }
    if (notifyUserClose) {
      void chrome.runtime
        .sendMessage({ type: "PANEL_CLOSED_BY_USER" })
        .catch(() => undefined);
    }
  };

  closeBtn.addEventListener("click", () => stop(true));

  const onPageHide = () => stop(false);

  const update = (nextPayload: FloatingPanelPayload): boolean => {
    if (destroyed || location.origin !== nextPayload.frameOrigin) return false;
    if (nextPayload.panelClosedEpoch < payload.panelClosedEpoch) {
      return false;
    }
    payload = nextPayload;
    inlineNotice = null;
    recomputeMaxCueDurations();
    bindVideo(payload.playerId);
    syncControls();
    renderSubtitle();
    if (nativeTrackActive) syncNativeTrack();
    applyPosition();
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
    };
    if (
      typed.type === "STOP_FRILSUB_OVERLAY" ||
      typed.type === "STOP_FRILSUB_PANEL"
    ) {
      stop(false);
      sendResponse({ ok: true });
    } else if (typed.type === "UPDATE_FRILSUB_PANEL" && typed.payload) {
      sendResponse({ ok: update(typed.payload) });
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
  const mutationObserver = new MutationObserver(() => {
    if (boundVideo && !boundVideo.isConnected) {
      detachVideo();
      clearSubtitlesForVideoReplacement();
    }
  });

  const resizeObserver = new ResizeObserver(() => {
    if (!destroyed && !resizing) applyPosition();
  });

  try {
    getMountContainer().append(host);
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
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("keydown", onDocumentKeyDown, true);
    document.addEventListener("fullscreenchange", syncFullscreenPresentation);
    document.addEventListener(
      "webkitfullscreenchange",
      syncFullscreenPresentation,
    );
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
    (frameOrigin !== payload.origin && !(await hasHostAccess(frameOrigin)))
  ) {
    throw new Error("permissionDenied");
  }
  const updated = (await chrome.tabs
    .sendMessage(tabId, { type: "UPDATE_FRILSUB_PANEL", payload }, { frameId })
    .catch(() => null)) as { ok?: boolean } | null;
  if (updated?.ok) return true;

  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: mountFloatingSubtitlePanel,
    args: [payload],
  });
  try {
    await assertPlayerAccess(tabId, payload.origin);
  } catch (error) {
    await stopVideoOverlay(tabId, frameId);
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
      { frameId: payload.frameId },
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
