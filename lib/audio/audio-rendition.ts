/**
 * Chooses which of a stream's audio tracks to read. Metadata only: nothing here
 * proves that a track can be read or decoded.
 */
export interface AudioRendition {
  /** BCP-47 or ISO 639 tag as written in the manifest, or "". */
  readonly language: string;
  /** DEFAULT=YES in HLS, the "main" role in DASH. */
  readonly isDefault: boolean;
  /** Audio description, commentary and other additions to the main sound. */
  readonly isSupplementary: boolean;
  /** When the page last requested this track, as a position; -1 for never. */
  readonly observedAt: number;
}

/** What is known about the sound the user wants. */
export interface AudioSelection {
  /** The spoken language the user chose, or "" for automatic. */
  readonly language?: string;
  /** Addresses the page requested, in order. They only support a choice. */
  readonly observedUrls?: readonly string[];
}

/** "eng", "en" and "en-US" are the same spoken language here. */
export function primaryLanguage(tag: string | undefined): string {
  if (!tag || /^(?:und|zxx|mul|mis)\b/i.test(tag.trim())) return "";
  try {
    const canonical = Intl.getCanonicalLocales(tag.trim())[0] ?? "";
    return canonical.split("-")[0]?.toLowerCase() ?? "";
  } catch {
    return "";
  }
}

/**
 * The candidates that carry the wanted sound, best evidence first: the language
 * the user chose, the track the player uses, the track the publisher marks as
 * the main one. Several languages without any of these are not guessed at.
 */
export function selectAudioRenditions<T extends AudioRendition>(
  renditions: readonly T[],
  language = "",
): readonly T[] {
  const main = renditions.filter((item) => !item.isSupplementary);
  const pool = main.length > 0 ? main : renditions;
  const wanted = primaryLanguage(language);
  if (wanted) {
    const chosen = pool.filter(
      (item) => primaryLanguage(item.language) === wanted,
    );
    if (chosen.length > 0) return chosen;
  }
  const inLanguageOf = (item: T) =>
    pool.filter(
      (other) =>
        primaryLanguage(other.language) === primaryLanguage(item.language),
    );
  const [latest] = [...pool].sort((a, b) => b.observedAt - a.observedAt);
  if (latest && latest.observedAt >= 0) return inLanguageOf(latest);
  const marked = pool.find((item) => item.isDefault);
  if (marked) return inLanguageOf(marked);
  if (new Set(pool.map((item) => primaryLanguage(item.language))).size > 1) {
    throw new Error("audioTrackChoiceNeeded");
  }
  return pool;
}

/** Last position of each address, for `AudioRendition.observedAt`. */
export function observedPositions(
  selection: AudioSelection,
): ReadonlyMap<string, number> {
  return new Map((selection.observedUrls ?? []).map((url, at) => [url, at]));
}

const UNREADABLE_AUDIO_CODEC = /^(?:ac-3|ec-3|ac-4|dts[a-z]|mhm1|mha1)/i;
const VIDEO_CODEC = /^(?:avc|hvc|hev|vp0?[89]|av01|dvh|dva|mp4v|theora|s263)/i;

/** False only when the manifest names audio codecs and Chrome has none of them. */
export function mayDecodeAudio(codecs: string | undefined): boolean {
  const audio = (codecs ?? "")
    .split(",")
    .map((codec) => codec.trim())
    .filter((codec) => codec && !VIDEO_CODEC.test(codec));
  return (
    audio.length === 0 ||
    audio.some((codec) => !UNREADABLE_AUDIO_CODEC.test(codec))
  );
}

/** True when the manifest says this stream carries sound and no picture. */
export function isAudioOnly(codecs: string | undefined): boolean {
  const list = (codecs ?? "")
    .split(",")
    .map((codec) => codec.trim())
    .filter(Boolean);
  return list.length > 0 && !list.some((codec) => VIDEO_CODEC.test(codec));
}
