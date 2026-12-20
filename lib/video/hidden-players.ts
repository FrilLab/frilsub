import type { DiscoveredPageMedia, VideoPlayer } from "./players";

/**
 * Some pages take their video away while they are not in focus, and opening the
 * popup is enough for that. Such a player can only be seen while the popup is
 * closed, so it is remembered from then.
 */

/** The player has loaded something, as opposed to an empty element. */
export function hasMedia(player: VideoPlayer): boolean {
  return (
    player.duration !== null ||
    player.isLive === true ||
    player.drmProtected === true
  );
}

/**
 * The page's players, with those it only hides while it is not in focus. A
 * new video in the same frame replaces what was there.
 */
export function withHiddenPlayers(
  known: {
    readonly documentId: string | null | undefined;
    readonly players: readonly VideoPlayer[];
  },
  found: Pick<DiscoveredPageMedia, "documentId" | "players" | "focused">,
): { readonly players: readonly VideoPlayer[]; readonly hidden: boolean } {
  const usable = new Set(found.players.filter(hasMedia).map(({ id }) => id));
  if (found.focused !== false || known.documentId !== found.documentId) {
    return { players: found.players, hidden: false };
  }
  const knownIds = new Set(known.players.map(({ id }) => id));
  const replacedFrames = new Set(
    found.players
      .filter(({ id }) => usable.has(id) && !knownIds.has(id))
      .map(({ frameId }) => frameId ?? 0),
  );
  const remembered = known.players.filter(
    (player) =>
      hasMedia(player) &&
      !usable.has(player.id) &&
      !replacedFrames.has(player.frameId ?? 0),
  );
  if (remembered.length === 0) return { players: found.players, hidden: false };
  const ids = new Set(remembered.map(({ id }) => id));
  return {
    players: [
      ...remembered.map((player) => ({ ...player, paused: true })),
      ...found.players.filter(({ id }) => !ids.has(id)),
    ],
    hidden: true,
  };
}

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
export function watchForReturningVideoInDocument(): void {
  const scope = globalThis as typeof globalThis & {
    __frilsubReturnWatch?: boolean;
  };
  if (scope.__frilsubReturnWatch) return;
  scope.__frilsubReturnWatch = true;
  const report = () => {
    if (!document.hasFocus()) return;
    void chrome.runtime
      .sendMessage({ type: "PAGE_VIDEO_MAY_BE_BACK" })
      .catch(() => undefined);
  };
  window.addEventListener("focus", report);
  // Media events do not bubble, but they can be caught on the way down.
  document.addEventListener("loadedmetadata", report, true);
}
