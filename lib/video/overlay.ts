import type { SubtitleTrack } from "../../types/subtitle";
import { assertPlayerAccess } from "./players";

export interface OverlayCue {
  startMs: number;
  endMs: number;
  text: string;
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
    const text = other ? `${cue.text}\n${other.text}` : cue.text;
    total += text.length;
    if (total > 2 * 1024 * 1024) return null;
    if (text.trim())
      cues.push({ startMs: cue.startMs, endMs: cue.endMs, text });
  }
  return cues.length ? cues : null;
}

type OverlayState = { stop: () => void; playerId: string; label: string };

// Chrome serializes this function. The native text track follows currentTime,
// seeking, pause, playbackRate and fullscreen without capturing any media.
export function installVideoOverlay(
  origin: string,
  playerId: string,
  cues: OverlayCue[],
  label: string,
): boolean {
  if (location.origin !== origin || typeof VTTCue !== "function") return false;
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: { ids: WeakMap<HTMLVideoElement, string> };
    __frilsubOverlay?: OverlayState;
    __frilsubNativeTracks?: WeakMap<HTMLVideoElement, Map<string, TextTrack>>;
  };
  const video = Array.from(document.querySelectorAll("video")).find(
    (element) => scope.__frilsubPlayers?.ids.get(element) === playerId,
  );
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0)
    return false;
  scope.__frilsubOverlay?.stop();
  scope.__frilsubNativeTracks ??= new WeakMap<
    HTMLVideoElement,
    Map<string, TextTrack>
  >();
  let tracksByLabel = scope.__frilsubNativeTracks.get(video);
  if (!tracksByLabel) {
    tracksByLabel = new Map<string, TextTrack>();
    scope.__frilsubNativeTracks.set(video, tracksByLabel);
  }
  let track = tracksByLabel.get(label);
  if (!track) {
    track = video.addTextTrack("subtitles", label);
    tracksByLabel.set(label, track);
  }
  const nativeTrack = track;
  nativeTrack.mode = "hidden";
  const installed: VTTCue[] = [];
  const stop = () => {
    nativeTrack.mode = "disabled";
    for (const cue of installed) {
      try {
        nativeTrack.removeCue(cue);
      } catch {
        /* already detached */
      }
    }
    installed.length = 0;
    observer.disconnect();
    video.removeEventListener("emptied", stop);
    video.removeEventListener("loadstart", stop);
    window.removeEventListener("pagehide", stop);
    chrome.runtime.onMessage.removeListener(onMessage);
    if (scope.__frilsubOverlay?.stop === stop) delete scope.__frilsubOverlay;
  };
  const onMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (
      sender.id !== chrome.runtime.id ||
      typeof message !== "object" ||
      !message
    )
      return;
    if ((message as { type?: string }).type === "STOP_FRILSUB_OVERLAY") {
      stop();
      sendResponse({ ok: true });
    } else if ((message as { type?: string }).type === "GET_FRILSUB_OVERLAY") {
      sendResponse({ playerId, label });
    }
  };
  const observer = new MutationObserver(() => {
    if (!video.isConnected) stop();
  });
  try {
    for (const item of cues) {
      // VTTCue is markup-aware: encode user-controlled subtitle text.
      const escaped = item.text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const cue = new VTTCue(item.startMs / 1000, item.endMs / 1000, escaped);
      nativeTrack.addCue(cue);
      installed.push(cue);
    }
    scope.__frilsubOverlay = { stop, playerId, label };
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    video.addEventListener("emptied", stop);
    video.addEventListener("loadstart", stop);
    window.addEventListener("pagehide", stop);
    chrome.runtime.onMessage.addListener(onMessage);
    nativeTrack.mode = "showing";
    return true;
  } catch {
    stop();
    return false;
  }
}

export async function startVideoOverlay(
  tabId: number,
  origin: string,
  playerId: string,
  cues: OverlayCue[],
  label: string,
) {
  await assertPlayerAccess(tabId, origin);
  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: installVideoOverlay,
    args: [origin, playerId, cues, label],
  });
  try {
    await assertPlayerAccess(tabId, origin);
  } catch (error) {
    await stopVideoOverlay(tabId);
    throw error;
  }
  return result[0]?.result === true;
}

export async function stopVideoOverlay(tabId: number) {
  await chrome.tabs
    .sendMessage(tabId, { type: "STOP_FRILSUB_OVERLAY" }, { frameId: 0 })
    .catch(() => undefined);
}
