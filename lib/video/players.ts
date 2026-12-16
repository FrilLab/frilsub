import { hasHostAccess, webOrigin } from "../permissions";

export interface VideoPlayer {
  id: string;
  duration: number | null;
  width: number;
  height: number;
  paused: boolean;
}

interface PlayerRegistry {
  ids: WeakMap<HTMLVideoElement, string>;
  nextId: number;
  documentId: string;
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
  return Array.from(document.querySelectorAll("video"))
    .slice(0, 100)
    .map((video) => {
      let id = registry.ids.get(video);
      if (!id) {
        id = `${registry.documentId}:${++registry.nextId}`;
        registry.ids.set(video, id);
      }
      return {
        id,
        duration:
          Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : null,
        width: video.videoWidth,
        height: video.videoHeight,
        paused: video.paused,
      };
    });
}

export async function assertPlayerAccess(tabId: number, origin: string) {
  const [tab, state, scripting] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.runtime.sendMessage({ type: "GET_STATE", tabId }),
    chrome.permissions.contains({ permissions: ["scripting"] }),
  ]);
  if (
    !scripting ||
    !tab.active ||
    tab.pendingUrl ||
    webOrigin(tab.url) !== origin ||
    !state?.ok ||
    !state.enabled ||
    !state.granted ||
    !state.allowed ||
    state.origin !== origin ||
    !(await hasHostAccess(origin))
  )
    throw new Error("permissionDenied");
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
