import { hasHostAccess, webOrigin } from "../permissions";

export type VideoSourceKind = "direct" | "mse-blob" | "none" | "other";

export interface VideoPlayer {
  id: string;
  duration: number | null;
  width: number;
  height: number;
  paused: boolean;
  visible?: boolean;
  visibleArea?: number;
  isLive?: boolean;
  drmProtected?: boolean;
  srcKind?: VideoSourceKind;
  /** Non-reversible FNV-1a hash of exact currentSrc (for unambiguous direct audio matching). */
  srcHash?: string;
  /** Sanitized origin + pathname without query parameters or fragments. */
  srcCanonicalPath?: string;
}

interface PlayerRegistry {
  ids: WeakMap<HTMLVideoElement, string>;
  nextId: number;
  documentId: string;
}

/**
 * Selects the best default video player for automatic discovery:
 * visible + playing > visible + finite duration > playing + finite duration >
 * any finite duration > any visible video > first video.
 */
export function selectPreferredVideoPlayer(
  players: readonly VideoPlayer[],
): VideoPlayer | null {
  if (players.length === 0) return null;
  const score = (player: VideoPlayer): number => {
    const visible = player.visible !== false;
    const playing = !player.paused;
    const finite = player.duration !== null && player.duration > 0;
    const area = Math.min(
      player.visibleArea ?? player.width * player.height,
      4_000_000,
    );
    return (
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

// Serialized by Chrome; keep this function self-contained and in the isolated world.
export function discoverVideoPlayers(expectedOrigin: string): VideoPlayer[] {
  if (location.origin !== expectedOrigin) return [];
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: PlayerRegistry;
  };
  scope.__frilsubPlayers ??= {
    ids: new WeakMap<HTMLVideoElement, string>(),
    nextId: 0,
    documentId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join(
      "-",
    ),
  };
  const registry = scope.__frilsubPlayers;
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

  return Array.from(document.querySelectorAll("video"))
    .slice(0, 100)
    .map((video) => {
      let id = registry.ids.get(video);
      if (!id) {
        id = `${registry.documentId}:${++registry.nextId}`;
        registry.ids.set(video, id);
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

      const rawSrc = (video.currentSrc || video.src || "").trim();
      let srcKind: VideoSourceKind = "none";
      let srcHash: string | undefined;
      let srcCanonicalPath: string | undefined;
      if (rawSrc.startsWith("blob:")) {
        srcKind = "mse-blob";
      } else if (
        rawSrc.startsWith("http://") ||
        rawSrc.startsWith("https://")
      ) {
        srcKind = "direct";
        try {
          const parsed = new URL(rawSrc);
          srcHash = hashUrl(parsed.href);
          srcCanonicalPath = `${parsed.origin}${parsed.pathname}`;
        } catch {
          srcKind = "other";
        }
      } else if (rawSrc) {
        srcKind = "other";
      }

      const isLive = video.duration === Number.POSITIVE_INFINITY;
      const drmProtected = Boolean(
        (video as HTMLVideoElement & { mediaKeys?: unknown }).mediaKeys,
      );

      return {
        id,
        duration:
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : null,
        width: video.videoWidth || Math.round(rect.width),
        height: video.videoHeight || Math.round(rect.height),
        paused: video.paused,
        visible,
        visibleArea,
        isLive,
        drmProtected,
        srcKind,
        ...(srcHash ? { srcHash } : {}),
        ...(srcCanonicalPath ? { srcCanonicalPath } : {}),
      };
    });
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

export async function findVideoPlayers(
  tabId: number,
  origin: string,
): Promise<VideoPlayer[]> {
  await assertPlayerAccess(tabId, origin);
  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: discoverVideoPlayers,
    args: [origin],
  });
  await assertPlayerAccess(tabId, origin);
  return result[0]?.result ?? [];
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
  const video = Array.from(document.querySelectorAll("video")).find(
    (element) => scope.__frilsubPlayers?.ids.get(element) === playerId,
  );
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
): Promise<boolean> {
  if (!Number.isSafeInteger(timeMs) || timeMs < 0) return false;
  await assertPlayerAccess(tabId, origin);
  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: seekDiscoveredVideo,
    args: [origin, playerId, timeMs / 1000],
  });
  await assertPlayerAccess(tabId, origin);
  return result[0]?.result === true;
}
