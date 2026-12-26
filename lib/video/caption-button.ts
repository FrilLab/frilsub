import type { SubtitleEntry, SubtitleTrack } from "../../types/subtitle";

/**
 * Many players, YouTube's among them, request their captions only once the
 * viewer turns them on. After the user asked for subtitles and none were found,
 * FrilSub turns them on for a moment, as the user would, and reads the file that
 * the player then requests. Nothing here is specific to one site.
 */

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
/**
 * Presses the caption button of a player. Only a button that is found in that
 * player, says that it is for captions and says that it is off is pressed. One
 * that opens a menu or does not tell its state is left alone.
 */
export function pressCaptionButtonInDocument(
  expectedOrigin: string,
  playerId: string,
): boolean {
  if (location.origin !== expectedOrigin) return false;
  const scope = globalThis as typeof globalThis & {
    __frilsubPlayers?: { elements: Map<string, WeakRef<HTMLMediaElement>> };
    __frilsubCaptionButton?: WeakRef<HTMLElement>;
  };
  const video = scope.__frilsubPlayers?.elements.get(playerId)?.deref();
  if (!video?.isConnected) return false;

  const captionName =
    /(?<![a-z])(?:closed[\s_-]?captions?|captions?|subtitles?|cc)(?![a-z])|자막|字幕|untertitel|sous-titres|subt[ií]tulos|legendas|sottotitoli|ondertitel|napisy|субтитр|altyaz|phụ đề/i;
  const otherPurpose =
    /setting|option|preference|style|language|upload|edit|search|transcript|download|unavailable|not available|설정|옵션|언어|다운로드|없음|없습니다|設定|オプション|言語|ダウンロード|できません/i;
  const isOffCaptionButton = (element: HTMLElement): boolean => {
    const attribute = (name: string) => element.getAttribute(name) ?? "";
    const label = `${attribute("aria-label")} ${attribute("title")}`;
    const name = `${label} ${element.localName} ${element.id} ${attribute("class")} ${attribute("data-plyr")}`;
    const state = attribute("aria-pressed") || attribute("aria-checked");
    return (
      state === "false" &&
      captionName.test(name) &&
      !otherPurpose.test(label) &&
      !/^(?:menuitem|option|radio|tab)/.test(attribute("role")) &&
      !/^(?:true|menu|listbox|dialog)$/.test(attribute("aria-haspopup")) &&
      attribute("aria-disabled") !== "true" &&
      !element.hasAttribute("disabled") &&
      // Not something that leads elsewhere or sends a form.
      !element.closest("a[href], form") &&
      element.getClientRects().length > 0
    );
  };
  const shadowOf = (element: Element): ShadowRoot | null => {
    if (element.shadowRoot) return element.shadowRoot;
    try {
      return chrome.dom?.openOrClosedShadowRoot?.(element as HTMLElement);
    } catch {
      return null;
    }
  };

  // From the video outwards, as far as there is no other video.
  let around: Element = video;
  for (let depth = 0; depth < 15; depth += 1) {
    const root = around.getRootNode();
    const parent: Element | null =
      around.parentElement ?? (root as Partial<ShadowRoot>).host ?? null;
    if (!parent || parent === document.documentElement) return false;
    around = parent;
    const buttons: HTMLElement[] = [];
    let videos = 0;
    let visited = 0;
    const roots: (Element | ShadowRoot)[] = [around];
    const ownShadow = shadowOf(around);
    if (ownShadow) roots.push(ownShadow);
    for (let next = roots.shift(); next; next = roots.shift()) {
      for (const element of Array.from(
        next.querySelectorAll<HTMLElement>("*"),
      )) {
        visited += 1;
        if (visited > 20_000) return false;
        if (element.localName === "video") videos += 1;
        else if (isOffCaptionButton(element)) buttons.push(element);
        const shadow = shadowOf(element);
        if (shadow) roots.push(shadow);
      }
    }
    if (videos > 1) return false;
    if (buttons.length === 0) continue;
    const button = buttons[0];
    if (buttons.length > 1 || !button) return false;
    scope.__frilsubCaptionButton = new WeakRef(button);
    button.click();
    return true;
  }
  return false;
}

// Serialized by Chrome; keep this function 100% self-contained in the isolated world.
/** Leaves the player's captions off again, unless someone already did. */
export function releaseCaptionButtonInDocument(expectedOrigin: string): void {
  if (location.origin !== expectedOrigin) return;
  const scope = globalThis as typeof globalThis & {
    __frilsubCaptionButton?: WeakRef<HTMLElement> | undefined;
  };
  const button = scope.__frilsubCaptionButton?.deref();
  scope.__frilsubCaptionButton = undefined;
  if (!button?.isConnected) return;
  const state =
    button.getAttribute("aria-pressed") ?? button.getAttribute("aria-checked");
  if (state === "true") button.click();
}

/**
 * The caption file that a player requested because its button was pressed. A
 * single new file in the player's own frame is the player's. Several may be
 * parts of a stream or belong to something else, so none of them is taken.
 */
export function captionsAfterPress(
  entries: readonly SubtitleEntry[],
  knownUrls: ReadonlySet<string>,
  player: { readonly frameId: number; readonly pageOrigin: string },
): SubtitleEntry | null {
  const fresh = entries.filter(
    (entry) =>
      !entry.excluded &&
      !knownUrls.has(entry.url) &&
      entry.sourceKind === "network" &&
      entry.pageOrigin === player.pageOrigin &&
      entry.frameId === player.frameId &&
      (entry.status === undefined || entry.status === "valid"),
  );
  return fresh.length === 1 ? (fresh[0] ?? null) : null;
}

/** Part of a caption stream ends long before the video does. */
export function reachesFarEnough(
  track: SubtitleTrack,
  durationMs: number | null,
): boolean {
  if (durationMs === null || track.timing !== "timed") return true;
  const endMs = track.cues.reduce(
    (latest, cue) => Math.max(latest, cue.endMs ?? cue.startMs),
    0,
  );
  return endMs >= durationMs / 3;
}
