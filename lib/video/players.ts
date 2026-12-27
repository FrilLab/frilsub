import { hasHostAccess, webOrigin } from "../permissions";

/** `blob` says nothing about what is behind it: a file or a media stream. */
export type VideoSourceKind = "direct" | "blob" | "none" | "other";

export interface VideoPlayer {
  id: string;
  duration: number | null;
  currentTimeMs?: number;
  width: number;
  height: number;
  paused: boolean;
  visible?: boolean;
  visibleArea?: number;
  isLive?: boolean;
  drmProtected?: boolean;
  /** Plays by itself, silently and again and again, like a page background. */
  ambient?: boolean;
  srcKind?: VideoSourceKind;
  /** Local non-cryptographic fingerprint of exact currentSrc for source matching. */
  srcHash?: string;
  /** Sanitized origin + pathname without query parameters or fragments. */
  srcCanonicalPath?: string;
  /** Frame ID where this player lives (0 = top-level document, >0 = authorized iframe). */
  frameId?: number;
  /** Sanitized origin of the frame containing this player. */
  frameOrigin?: string;
  /** Origin and path of an embedded YouTube player, which name its video. */
  embedUrl?: string;
}

export interface DiscoveredTrackElement {
  readonly playerId: string;
  readonly playerMediaKey?: string;
  readonly frameId?: number;
  readonly src: string;
  readonly label: string;
  readonly srclang: string;
  readonly isDefault: boolean;
  /** Set for `<track>` files that are not captions; they are never listed as such. */
  readonly kind?: "chapters" | "metadata";
}

export interface DiscoveredNativeCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface DiscoveredNativeSubtitleTrack {
  readonly id: string;
  readonly playerId: string;
  readonly playerMediaKey?: string;
  readonly frameId?: number;
  readonly documentId: string;
  readonly label: string;
  readonly language: string;
  readonly cues: readonly DiscoveredNativeCue[];
}

export interface DiscoveredDirectVideoMedia {
  readonly playerId: string;
  readonly frameId?: number;
  readonly url: string;
}

/**
 * A request the page has made, from Resource Timing. What it says about the
 * content is a hint: nothing here has been read or checked.
 */
export interface DiscoveredResource {
  readonly url: string;
  /** Reported by newer Chrome versions, and only where the server allows it. */
  readonly contentType?: string;
  readonly frameId?: number;
  /** Resource Timing initiatorType ("video", "audio", "track", "fetch", ...). */
  readonly initiatorType?: string;
}

export interface DiscoveredPageMedia {
  readonly documentId: string;
  /** False while the popup or another window is in front of the page. */
  readonly focused?: boolean;
  readonly frameOrigin?: string;
  readonly players: readonly VideoPlayer[];
  readonly trackElements: readonly DiscoveredTrackElement[];
  readonly nativeTracks: readonly DiscoveredNativeSubtitleTrack[];
  readonly directVideoMedia: readonly DiscoveredDirectVideoMedia[];
  readonly resources: readonly DiscoveredResource[];
  /** Captions inside the page are being read; they are there a moment later. */
  readonly loadingTracks?: boolean;
}

interface PlayerRegistry {
  ids: WeakMap<HTMLMediaElement, string>;
  /** Finds an element again, including inside an open shadow root. */
  elements: Map<string, WeakRef<HTMLMediaElement>>;
  nextId: number;
  documentId: string;
  /** Page-local addresses by hash. They never leave the page. */
  blobs: Map<string, string>;
}

/**
 * Selects the best default video player for automatic discovery:
 * visible + playing > visible + finite duration > playing + finite duration >
 * any finite duration > any visible video > first video. A silent loop only
 * comes before videos that are hidden or have no source.
 */
/**
 * Whether protected media of this page can only belong to another player: that
 * one holds keys, while the chosen one plays without any.
 */
export function isProtectionElsewhere(
  selected: VideoPlayer,
  players: readonly VideoPlayer[],
): boolean {
  return (
    !selected.drmProtected &&
    !selected.paused &&
    (selected.currentTimeMs ?? 0) > 0 &&
    players.some(
      (player) =>
        player.id !== selected.id &&
        player.drmProtected === true &&
        (player.frameId ?? 0) === (selected.frameId ?? 0),
    )
  );
}

export function selectPreferredVideoPlayer(
  players: readonly VideoPlayer[],
): VideoPlayer | null {
  if (players.length === 0) return null;
  const score = (player: VideoPlayer): number => {
    const visible = player.visible !== false;
    const playing = !player.paused;
    const finite = player.duration !== null && player.duration > 0;
    const area = Math.min(player.visibleArea ?? 0, 4_000_000);
    if (visible && player.ambient) {
      return (finite ? 2_000_000 : 50_000) + Math.round(area / 100);
    }
    // A paused video that has loaded nothing yet, but will.
    const waiting =
      visible &&
      !finite &&
      (player.srcKind === "direct" || player.srcKind === "blob") &&
      players.some((other) => other.ambient);
    return (
      (waiting ? 5_000_000 : 0) +
      (visible && playing ? 1_000_000_000 : 0) +
      (visible && finite ? 100_000_000 : 0) +
      (playing && finite ? 10_000_000 : 0) +
      (finite ? 1_000_000 : 0) +
      (visible ? 100_000 : 0) +
      Math.round(area / 100)
    );
  };
  let best = players[0] ?? null;
  let bestScore = best ? score(best) : -1;
  for (let i = 1; i < players.length; i += 1) {
    const candidate = players[i];
    if (!candidate) continue;
    const s = score(candidate);
    if (s > bestScore) {
      best = candidate;
      bestScore = s;
    }
  }
  return best;
}

/**
 * Filters out hidden/zero-sized decorative `<video>` placeholders and collapses
 * duplicate player entries so manual player selection only appears when
 * multiple legitimate video candidates actually exist.
 */
export function filterMeaningfulVideoPlayers(
  players: readonly VideoPlayer[],
): VideoPlayer[] {
  if (players.length === 0) return [];
  const byId = new Map<string, VideoPlayer>();
  for (const player of players) {
    if (player.id && !byId.has(player.id)) {
      byId.set(player.id, player);
    }
  }
  const uniqueById = Array.from(byId.values());
  if (uniqueById.length <= 1) return uniqueById;

  const isIrrelevant = (player: VideoPlayer): boolean => {
    const tiny = player.width <= 1 || player.height <= 1;
    if (tiny && player.paused) return true;
    const hidden = player.visible === false;
    const noMedia =
      player.srcKind === "none" &&
      (player.duration === null || player.duration <= 0);
    if (
      hidden &&
      player.paused &&
      (noMedia || player.width <= 0 || player.height <= 0)
    ) {
      return true;
    }
    if (
      hidden &&
      player.paused &&
      (player.visibleArea ?? 0) <= 0 &&
      player.duration === null
    ) {
      return true;
    }
    return false;
  };

  const meaningful = uniqueById.filter((player) => !isIrrelevant(player));
  const candidates = meaningful.length > 0 ? meaningful : uniqueById;
  if (candidates.length <= 1) return candidates;

  const ranked = [...candidates].sort((a, b) => {
    const best = selectPreferredVideoPlayer([a, b]);
    return best === a ? -1 : best === b ? 1 : 0;
  });
  const seenSignature = new Set<string>();
  const deduped: VideoPlayer[] = [];
  for (const player of ranked) {
    // Source identity is the verified exact URL (or exact blob URL), scoped to
    // its frame. Intrinsic/display resolution and duration are mutable media
    // metadata and must never split equivalent players into separate sources.
    const sig = player.srcHash
      ? `${player.frameId ?? 0}|${player.srcHash}`
      : null;
    if (sig) {
      if (seenSignature.has(sig)) continue;
      seenSignature.add(sig);
    }
    deduped.push(player);
  }
  return deduped;
}

/**
 * A manual picker is useful only when multiple verified sources remain visible
 * and playback does not identify one clear primary player.
 */
export function requiresManualPlayerSelection(
  players: readonly VideoPlayer[],
): boolean {
  if (players.length < 2) return false;
  const visibleWithIdentity = players.filter(
    (player) => player.visible !== false && Boolean(player.srcHash),
  );
  if (visibleWithIdentity.length < 2) return false;
  // A silent loop always plays, which says nothing about what is watched.
  const visiblePlaying = visibleWithIdentity.filter(
    (player) => !player.paused && !player.ambient,
  );
  return visiblePlaying.length !== 1;
}

/** ` · 26:36`, or the size where the length is not known. */
export function videoPlayerDetail(
  player: Pick<VideoPlayer, "width" | "height" | "duration">,
): string {
  const total = Math.round(player.duration ?? 0);
  if (!Number.isFinite(total) || total <= 0) {
    return ` · ${player.width}×${player.height}`;
  }
  const two = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  const clock =
    minutes < 60
      ? `${minutes}:${two(total % 60)}`
      : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(total % 60)}`;
  return ` · ${clock}`;
}

/**
 * Whether to show the video picker. Normally only when playback does not tell
 * which video is meant, but also to correct a choice that turned out wrong.
 */
export function offersPlayerChoice(
  players: readonly VideoPlayer[],
  selectedPlayerId: string | null,
  chosenByUser = false,
): boolean {
  if (requiresManualPlayerSelection(players)) return true;
  const choices = players.filter(
    (player) => player.visible !== false && Boolean(player.srcHash),
  );
  if (choices.length < 2) return false;
  if (chosenByUser) return true;
  const selected = choices.find(({ id }) => id === selectedPlayerId);
  return Boolean(selected && (selected.paused || selected.ambient));
}

/**
 * Compares verified media identity without considering player dimensions or
 * duration, both of which can change while the same source remains selected.
 */
export function hasSameVerifiedMediaIdentity(
  first: VideoPlayer | undefined,
  second: VideoPlayer | undefined,
): boolean {
  return Boolean(
    first?.srcHash &&
      second?.srcHash &&
      first.srcHash === second.srcHash &&
      first.srcKind === second.srcKind &&
      (first.frameId ?? 0) === (second.frameId ?? 0),
  );
}

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
export function discoverPageMediaInDocument(
  expectedOrigin: string,
  allowSubframe = false,
): DiscoveredPageMedia | null {
  const isTopFrame = window === window.top;
  if (isTopFrame) {
    if (location.origin !== expectedOrigin) return null;
  } else if (
    !allowSubframe ||
    (location.protocol !== "http:" && location.protocol !== "https:")
  ) {
    return null;
  }
  const frameOrigin = location.origin;
  const embedUrl =
    !isTopFrame &&
    /(?:^|\.)youtube(?:-nocookie)?\.com$/i.test(location.hostname) &&
    /^\/embed\/[\w-]{6,20}$/.test(location.pathname)
      ? `${location.origin}${location.pathname}`
      : undefined;
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: PlayerRegistry;
  };
  scope.__frilsubPlayers ??= {
    ids: new WeakMap<HTMLMediaElement, string>(),
    elements: new Map<string, WeakRef<HTMLMediaElement>>(),
    nextId: 0,
    documentId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join(
      "-",
    ),
    blobs: new Map<string, string>(),
  };
  const registry = scope.__frilsubPlayers;
  // An earlier version of the extension may have left its registry in the page.
  registry.blobs ??= new Map<string, string>();
  const hashUrl = (input: string): string => {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5 ^ 0x9e3779b9;
    for (let i = 0; i < input.length; i += 1) {
      const code = input.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code ^ (i & 0xff);
      h2 = Math.imul(h2, 0x01000193);
    }
    return (
      (h1 >>> 0).toString(16).padStart(8, "0") +
      (h2 >>> 0).toString(16).padStart(8, "0")
    );
  };
  const vw = window.innerWidth || document.documentElement.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;

  let loadingTracks = false;
  const players: VideoPlayer[] = [];
  const trackElements: DiscoveredTrackElement[] = [];
  const nativeTracks: DiscoveredNativeSubtitleTrack[] = [];
  const directVideoMedia: DiscoveredDirectVideoMedia[] = [];

  // Only a content script may look into closed shadow roots.
  const shadowOf = (element: Element): ShadowRoot | null => {
    if (element.shadowRoot) return element.shadowRoot;
    if (!(element instanceof HTMLElement)) return null;
    try {
      return chrome.dom?.openOrClosedShadowRoot?.(element) ?? null;
    } catch {
      return null;
    }
  };
  // Collect <video> and <audio> across light DOM and Shadow DOM roots.
  const collectPlayers = (root: Document | ShadowRoot): HTMLMediaElement[] => {
    const found: HTMLMediaElement[] = [];
    const seen = new Set<HTMLMediaElement>();
    const queue: Array<Document | ShadowRoot> = [root];
    let visitedRoots = 0;
    // Bounded for a page of endless components; players may be far down.
    while (queue.length > 0 && found.length < 100 && visitedRoots < 3_000) {
      const current = queue.shift();
      if (!current) break;
      visitedRoots += 1;
      for (const el of Array.from(
        current.querySelectorAll<HTMLMediaElement>("video, audio"),
      )) {
        if (!seen.has(el)) {
          seen.add(el);
          found.push(el);
          if (found.length >= 100) break;
        }
      }
      for (const node of Array.from(current.querySelectorAll("*"))) {
        const shadow = queue.length < 3_000 ? shadowOf(node) : null;
        if (shadow) queue.push(shadow);
      }
    }
    return found;
  };
  const videos = collectPlayers(document);
  for (const video of videos) {
    let id = registry.ids.get(video);
    if (!id) {
      id = `${registry.documentId}:${++registry.nextId}`;
      registry.ids.set(video, id);
      registry.elements.set(id, new WeakRef(video));
    }
    const rect = video.getBoundingClientRect();
    const style = window.getComputedStyle(video);
    const interW = Math.max(
      0,
      Math.min(rect.right, vw) - Math.max(rect.left, 0),
    );
    const interH = Math.max(
      0,
      Math.min(rect.bottom, vh) - Math.max(rect.top, 0),
    );
    const visibleArea = Math.round(interW * interH);
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number.parseFloat(style.opacity || "1") > 0;

    const sourceChildSrc =
      Array.from(video.querySelectorAll<HTMLSourceElement>("source"))
        .map((source) => (source.src || "").trim())
        .find((value) => value.length > 0) ?? "";
    const rawSrc = (video.currentSrc || video.src || sourceChildSrc).trim();
    let srcKind: VideoSourceKind = "none";
    let srcHash: string | undefined;
    let srcCanonicalPath: string | undefined;
    if (rawSrc.startsWith("blob:")) {
      srcKind = "blob";
      // A blob URL is a stable identity for one object. Hash it here; never
      // serialize or display the opaque URL itself.
      srcHash = hashUrl(rawSrc);
      registry.blobs.delete(srcHash);
      registry.blobs.set(srcHash, rawSrc);
      const [oldest] = registry.blobs.keys();
      if (registry.blobs.size > 20 && oldest) registry.blobs.delete(oldest);
    } else if (rawSrc.startsWith("http://") || rawSrc.startsWith("https://")) {
      srcKind = "direct";
      try {
        const parsed = new URL(rawSrc);
        srcHash = hashUrl(parsed.href);
        srcCanonicalPath = `${parsed.origin}${parsed.pathname}`;
        directVideoMedia.push({ playerId: id, url: parsed.href });
      } catch {
        srcKind = "other";
      }
    } else if (rawSrc) {
      srcKind = "other";
    }

    const isLive = video.duration === Number.POSITIVE_INFINITY;
    const drmProtected = Boolean(
      (video as HTMLMediaElement & { mediaKeys?: unknown }).mediaKeys,
    );

    players.push({
      id,
      duration:
        Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : null,
      currentTimeMs:
        Number.isFinite(video.currentTime) && video.currentTime >= 0
          ? Math.round(video.currentTime * 1000)
          : 0,
      width:
        (video instanceof HTMLVideoElement && video.videoWidth) ||
        Math.round(rect.width),
      height:
        (video instanceof HTMLVideoElement && video.videoHeight) ||
        Math.round(rect.height),
      paused: video.paused,
      visible,
      visibleArea,
      isLive,
      drmProtected,
      ...(video.loop && (video.muted || video.volume === 0) && !video.controls
        ? { ambient: true }
        : {}),
      srcKind,
      ...(srcHash ? { srcHash } : {}),
      ...(srcCanonicalPath ? { srcCanonicalPath } : {}),
      frameOrigin,
      ...(embedUrl ? { embedUrl } : {}),
    });

    // Inspect HTML <track> elements associated with this video.
    const tracks = Array.from(video.querySelectorAll("track")).slice(0, 30);
    for (const trackEl of tracks) {
      const kind = (trackEl.kind || "").toLowerCase();
      const src = (trackEl.src || "").trim();
      if (!src.startsWith("http://") && !src.startsWith("https://")) continue;
      const nonCaption =
        kind === "chapters"
          ? "chapters"
          : kind === "metadata" || kind === "descriptions"
            ? "metadata"
            : null;
      if (kind && kind !== "subtitles" && kind !== "captions" && !nonCaption) {
        continue;
      }
      trackElements.push({
        playerId: id,
        ...(srcHash ? { playerMediaKey: srcHash } : {}),
        src,
        label: (trackEl.label || "").trim().slice(0, 80),
        srclang: (trackEl.srclang || "").trim().slice(0, 32),
        isDefault: Boolean(trackEl.default),
        ...(nonCaption ? { kind: nonCaption } : {}),
      });
    }

    // Inspect already-loaded native HTMLVideoElement textTracks cues (skip FrilSub's own fallback tracks).
    if (video.textTracks && video.textTracks.length > 0) {
      for (
        let tIdx = 0;
        tIdx < Math.min(video.textTracks.length, 20);
        tIdx += 1
      ) {
        const textTrack = video.textTracks[tIdx];
        if (!textTrack) continue;
        if (textTrack.kind !== "subtitles" && textTrack.kind !== "captions") {
          continue;
        }
        if ((textTrack.label || "").startsWith("FrilSub")) continue;
        // Chrome hides the cues of a track that is off. A file on the web is
        // listed by its address and never loaded here; any other track has its
        // cues in the page already and is only made readable for a moment.
        const isOff = textTrack.mode === "disabled";
        const element = isOff
          ? tracks.find((candidate) => candidate.track === textTrack)
          : undefined;
        if (element && /^https?:/i.test(element.src)) continue;
        if (element && element.readyState === 0) {
          const restore = () => {
            if (textTrack.mode === "hidden") textTrack.mode = "disabled";
          };
          element.addEventListener("load", restore, { once: true });
          element.addEventListener("error", restore, { once: true });
          textTrack.mode = "hidden";
          loadingTracks = true;
          continue;
        }
        if (element && element.readyState !== 2) {
          loadingTracks ||= element.readyState === 1;
          continue;
        }
        if (isOff) textTrack.mode = "hidden";
        // The list empties again with the track, so take the cues out of it.
        const cueList = Array.from(textTrack.cues ?? []);
        if (isOff) textTrack.mode = "disabled";
        if (cueList.length === 0) continue;
        const extracted: DiscoveredNativeCue[] = [];
        let totalChars = 0;
        const limit = Math.min(cueList.length, 5_000);
        // Strip cue formatting tags via multi-pass scanning (no single-pass
        // HTML tag regex) so nested sequences cannot survive while plain `<`
        // characters stay intact.
        const stripCueTags = (input: string): string => {
          let out = input;
          for (let pass = 0; pass < 8; pass += 1) {
            let next = "";
            let changed = false;
            let i = 0;
            while (i < out.length) {
              if (out[i] === "<") {
                const close = out.indexOf(">", i + 1);
                const nested = out.indexOf("<", i + 1);
                if (close > i + 1 && (nested === -1 || close < nested)) {
                  i = close + 1;
                  changed = true;
                  continue;
                }
              }
              next += out[i];
              i += 1;
            }
            out = next;
            if (!changed) break;
          }
          return out;
        };
        for (let cIdx = 0; cIdx < limit; cIdx += 1) {
          const cue = cueList[cIdx] as TextTrackCue & { text?: string };
          if (!cue || typeof cue.text !== "string") continue;
          const clean = stripCueTags(cue.text)
            .split("\n")
            .reduce<string[]>((acc, line) => {
              const hadMarker = /^[ \t]*>{2,}/.test(line);
              const stripped = hadMarker
                ? line.replace(/^[ \t]*>{2,}[ \t]*/, "")
                : line;
              if (!(hadMarker && !stripped.trim())) acc.push(stripped);
              return acc;
            }, [])
            .join("\n")
            .trim();
          if (!clean) continue;
          const startMs = Math.max(0, Math.round(cue.startTime * 1000));
          const endMs = Math.max(startMs + 1, Math.round(cue.endTime * 1000));
          if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)) {
            continue;
          }
          totalChars += clean.length;
          if (totalChars > 120_000) break;
          extracted.push({ startMs, endMs, text: clean });
        }
        if (extracted.length > 0) {
          nativeTracks.push({
            id: `native:${id}:${tIdx}:${hashUrl(`${textTrack.label}|${textTrack.language}|${extracted.length}`)}`,
            playerId: id,
            ...(srcHash ? { playerMediaKey: srcHash } : {}),
            documentId: registry.documentId,
            label: (
              textTrack.label ||
              textTrack.language ||
              `Track ${tIdx + 1}`
            )
              .trim()
              .slice(0, 80),
            language: (textTrack.language || "").trim().slice(0, 32),
            cues: extracted,
          });
        }
      }
    }
  }

  // Recover already-loaded HTTP(S) resource URLs from PerformanceResourceTiming
  // so captions and direct media loaded before FrilSub activation are discoverable
  // without requiring a page reload.
  const seenUrls = new Set<string>();
  const resources: DiscoveredResource[] = [];
  try {
    const entries = performance.getEntriesByType(
      "resource",
    ) as (PerformanceResourceTiming & { contentType?: string })[];
    const recent = entries.length - 300;
    const EARLY_MEDIA_RE =
      /\.(?:m3u8|mpd|mp4|m4v|m4a|mov|mkv|webm|weba|mp3|wav|ogg|oga|ogv|opus|flac|aac|vtt|srt|ttml|dfxp|ass|ssa|sbv|json3?|srv[123]|smi|sami)(?:[?#]|$)|(?:^|[/_.-])(?:timedtext|subtitles?|captions?|manifest|dash|hls)(?:$|[/_.-])/i;
    for (let i = Math.max(0, entries.length - 5_000); i < entries.length; i++) {
      const entry = entries[i];
      const name = entry?.name;
      const contentType = entry?.contentType;
      const initiatorType =
        typeof entry?.initiatorType === "string"
          ? entry.initiatorType.toLowerCase()
          : "";
      const isMediaInitiator =
        initiatorType === "video" ||
        initiatorType === "audio" ||
        initiatorType === "track";
      const isMediaContentType =
        typeof contentType === "string" &&
        /^(?:audio\/|video\/|text\/vtt|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml|ttml\+xml|x-subrip))/i.test(
          contentType,
        );
      if (
        typeof name !== "string" ||
        name.length > 8192 ||
        !(name.startsWith("http://") || name.startsWith("https://")) ||
        seenUrls.has(name) ||
        (i < recent &&
          !isMediaInitiator &&
          !isMediaContentType &&
          !EARLY_MEDIA_RE.test(name))
      ) {
        continue;
      }
      seenUrls.add(name);
      resources.push({
        url: name,
        ...(typeof contentType === "string" && contentType
          ? { contentType: contentType.slice(0, 120) }
          : {}),
        ...(initiatorType ? { initiatorType: initiatorType.slice(0, 32) } : {}),
      });
    }
  } catch {
    // Performance API unavailable.
  }

  return {
    documentId: registry.documentId,
    focused: document.hasFocus(),
    frameOrigin,
    players,
    trackElements,
    nativeTracks,
    directVideoMedia,
    resources,
    ...(loadingTracks ? { loadingTracks } : {}),
  };
}

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
export function listMediaRequestsInDocument(expectedOrigin: string): string[] {
  if (location.origin !== expectedOrigin) return [];
  return performance
    .getEntriesByType("resource")
    .slice(-1_000)
    .map(({ name }) => name)
    .filter((name) => /^https?:/.test(name) && name.length <= 8192);
}

// Serialized by Chrome; backward-compatible player-only discovery helper.
export function discoverVideoPlayers(expectedOrigin: string): VideoPlayer[] {
  const media = discoverPageMediaInDocument(expectedOrigin);
  return media ? [...media.players] : [];
}

export async function assertPlayerAccess(
  tabId: number,
  origin: string,
  options: { requireDetection?: boolean } = {},
) {
  const requireDetection = options.requireDetection ?? false;
  const [tab, scripting] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.permissions.contains({ permissions: ["scripting"] }),
  ]);
  if (!scripting || tab.pendingUrl || webOrigin(tab.url) !== origin) {
    throw new Error("permissionDenied");
  }
  if (requireDetection) {
    const state = await chrome.runtime.sendMessage({
      type: "GET_STATE",
      tabId,
    });
    if (
      !tab.active ||
      !state?.ok ||
      !state.enabled ||
      !state.granted ||
      !state.allowed ||
      state.origin !== origin ||
      !(await hasHostAccess(origin))
    ) {
      throw new Error("permissionDenied");
    }
  }
}

const FRAMES_WAIT_MS = 1_500;
const TRACK_LOAD_WAIT_MS = 200;
const FRAMES_WAIT_WITHOUT_PLAYER_MS = 5_000;

/**
 * Chrome answers only once every frame has, and an advert's frame may never do
 * so. The page itself is then enough, unless the player may be in a frame.
 */
async function inspectFrames(tabId: number, origin: string) {
  const inspect = (target: { allFrames: true } | { frameIds: number[] }) =>
    chrome.scripting.executeScript({
      target: { tabId, ...target },
      func: discoverPageMediaInDocument,
      args: [origin, true],
    });
  const allFrames = inspect({ allFrames: true });
  const within = (ms: number) =>
    Promise.race([
      allFrames,
      new Promise<null>((resolve) => setTimeout(resolve, ms, null)),
    ]);
  const complete = await within(FRAMES_WAIT_MS);
  if (complete) return complete;
  const top = await inspect({ frameIds: [0] });
  const topPlayers = filterMeaningfulVideoPlayers(
    top[0]?.result?.players ?? [],
  );
  if (
    topPlayers.some(
      (p) => p.duration !== null || p.isLive === true || p.srcKind !== "none",
    )
  ) {
    return top;
  }
  return (await within(FRAMES_WAIT_WITHOUT_PLAYER_MS)) ?? top;
}

export async function findPageMedia(
  tabId: number,
  origin: string,
): Promise<DiscoveredPageMedia | null> {
  await assertPlayerAccess(tabId, origin);
  // Inspect top-level document and authorized iframes using existing optional scripting permission.
  let results = await inspectFrames(tabId, origin);
  if (results.some(({ result }) => result?.loadingTracks)) {
    await new Promise((resolve) => setTimeout(resolve, TRACK_LOAD_WAIT_MS));
    results = await inspectFrames(tabId, origin);
  }
  await assertPlayerAccess(tabId, origin);

  const topFrame = results.find((r) => r.frameId === 0)?.result ?? null;
  if (!topFrame) return null;

  const mergedPlayers: VideoPlayer[] = topFrame.players.map((p) => ({
    ...p,
    frameId: 0,
    frameOrigin: p.frameOrigin ?? origin,
  }));
  const mergedTracks: DiscoveredTrackElement[] = topFrame.trackElements.map(
    (track) => ({ ...track, frameId: 0 }),
  );
  const mergedNative: DiscoveredNativeSubtitleTrack[] =
    topFrame.nativeTracks.map((track) => ({ ...track, frameId: 0 }));
  const mergedDirect: DiscoveredDirectVideoMedia[] =
    topFrame.directVideoMedia.map((media) => ({ ...media, frameId: 0 }));
  const mergedResources: DiscoveredResource[] = topFrame.resources.map(
    (resource) => ({ ...resource, frameId: 0 }),
  );
  const seenUrls = new Set(mergedResources.map(({ url }) => url));

  for (const frameResult of results) {
    if (frameResult.frameId === 0 || !frameResult.result) continue;
    const sub = frameResult.result;
    const subOrigin = sub.frameOrigin ? webOrigin(sub.frameOrigin) : undefined;
    if (!subOrigin) continue;
    // Only incorporate iframe media when the extension holds host access for that iframe origin.
    if (subOrigin !== origin && !(await hasHostAccess(subOrigin))) continue;
    const fId = frameResult.frameId;
    for (const p of sub.players) {
      mergedPlayers.push({ ...p, frameId: fId, frameOrigin: subOrigin });
    }
    for (const track of sub.trackElements) {
      mergedTracks.push({ ...track, frameId: fId });
    }
    for (const track of sub.nativeTracks) {
      mergedNative.push({ ...track, frameId: fId });
    }
    for (const media of sub.directVideoMedia) {
      mergedDirect.push({ ...media, frameId: fId });
    }
    for (const resource of sub.resources) {
      if (!seenUrls.has(resource.url)) {
        seenUrls.add(resource.url);
        mergedResources.push({ ...resource, frameId: fId });
      }
    }
  }

  return {
    documentId: topFrame.documentId,
    ...(topFrame.focused === undefined ? {} : { focused: topFrame.focused }),
    frameOrigin: origin,
    players: mergedPlayers,
    trackElements: mergedTracks,
    nativeTracks: mergedNative,
    directVideoMedia: mergedDirect,
    resources: mergedResources,
  };
}

export async function findVideoPlayers(
  tabId: number,
  origin: string,
): Promise<VideoPlayer[]> {
  const media = await findPageMedia(tabId, origin);
  return media ? [...media.players] : [];
}

// Serialized by Chrome; seeks an already-discovered video to inspect cue timing.
export function seekDiscoveredVideo(
  expectedOrigin: string,
  playerId: string,
  timeSeconds: number,
): boolean {
  if (
    location.origin !== expectedOrigin ||
    !Number.isFinite(timeSeconds) ||
    timeSeconds < 0
  ) {
    return false;
  }
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: PlayerRegistry;
  };
  const video = scope.__frilsubPlayers?.elements.get(playerId)?.deref();
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
    return false;
  }
  video.currentTime = Math.min(video.duration, Math.max(0, timeSeconds));
  return true;
}

export async function seekVideoPlayer(
  tabId: number,
  origin: string,
  playerId: string,
  timeMs: number,
  frameId = 0,
  frameOrigin?: string,
): Promise<boolean> {
  if (!Number.isSafeInteger(timeMs) || timeMs < 0) return false;
  await assertPlayerAccess(tabId, origin);
  const targetOrigin = frameOrigin ?? origin;
  if (targetOrigin !== origin && !(await hasHostAccess(targetOrigin))) {
    throw new Error("permissionDenied");
  }
  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: seekDiscoveredVideo,
    args: [targetOrigin, playerId, timeMs / 1000],
  });
  await assertPlayerAccess(tabId, origin);
  return result[0]?.result === true;
}
