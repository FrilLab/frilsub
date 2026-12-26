import { primaryLanguageSubtag } from "../ai/capability";
import { extractLanguageScript } from "../ai/languages";

/** What players and tools wrote before UTF-8, by the language of the file. */
function legacyEncodingsFor(language: string | undefined): readonly string[] {
  if (!language) return [];
  switch (primaryLanguageSubtag(language)) {
    case "ko":
      return ["euc-kr"];
    case "ja":
      return ["shift_jis", "euc-jp"];
    case "zh":
      return extractLanguageScript(language) === "Hant"
        ? ["big5", "gb18030"]
        : ["gb18030", "big5"];
    case "ru":
    case "uk":
    case "bg":
      return ["windows-1251"];
    default:
      return [];
  }
}

function decode(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    // Unknown to this browser, or not written in this encoding.
    return null;
  }
}

/** Share of the characters beyond ASCII that `pattern` matches. */
function share(text: string, pattern: RegExp): number {
  // Full-width punctuation is common to all of these languages.
  const letters = text.match(/[^\p{ASCII}\p{P}\p{Z}\p{C}]/gu) ?? [];
  return letters.length === 0
    ? 0
    : letters.filter((letter) => pattern.test(letter)).length / letters.length;
}

/** UTF-16 without a mark: Latin text and all timestamps have a zero byte. */
function utf16WithoutMark(bytes: Uint8Array): string | null {
  const length = Math.min(bytes.length, 512) & ~1;
  if (length < 8) return null;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < length; i += 2) {
    if (bytes[i] === 0) even += 1;
    if (bytes[i + 1] === 0) odd += 1;
  }
  const half = length / 2;
  if (odd > half * 0.3 && even < half * 0.05) return "utf-16le";
  if (even > half * 0.3 && odd < half * 0.05) return "utf-16be";
  return null;
}

/** Whether most bytes beyond ASCII come in runs, as in East Asian encodings. */
function isMultiByte(bytes: Uint8Array): boolean {
  let high = 0;
  let paired = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if ((bytes[i] ?? 0) < 0x80) continue;
    high += 1;
    if ((bytes[i - 1] ?? 0) >= 0x80 || (bytes[i + 1] ?? 0) >= 0x80) paired += 1;
  }
  return high > 0 && paired / high > 0.6;
}

/**
 * Reads the bytes of a subtitle file as text. A byte-order mark and valid UTF-8
 * are certain; then comes what the server says, and then what fits the language.
 */
export function decodeSubtitleBytes(
  bytes: Uint8Array,
  hints: { readonly contentType?: string; readonly language?: string } = {},
): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  const unmarked = utf16WithoutMark(bytes);
  if (unmarked) return new TextDecoder(unmarked).decode(bytes);
  const utf8 = decode(bytes, "utf-8");
  if (utf8 !== null) return utf8;

  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(hints.contentType ?? "");
  const stated = [
    // Servers add this one to every text file; the bytes have disproved it.
    ...(charset?.[1] && !/^utf-?8$/i.test(charset[1]) ? [charset[1]] : []),
    ...legacyEncodingsFor(hints.language),
  ];
  for (const encoding of stated) {
    const text = decode(bytes, encoding);
    if (text !== null) return text;
  }
  if (isMultiByte(bytes)) {
    const korean = decode(bytes, "euc-kr");
    if (korean !== null && share(korean, /\p{sc=Hangul}/u) > 0.9) return korean;
    for (const encoding of ["shift_jis", "euc-jp"]) {
      const japanese = decode(bytes, encoding);
      if (
        japanese !== null &&
        // Half-width kana is what other encodings look like as Shift_JIS.
        share(japanese, /[\u3041-\u30ff]/u) > 0.3
      ) {
        return japanese;
      }
    }
    for (const encoding of ["gb18030", "big5"]) {
      const chinese = decode(bytes, encoding);
      if (chinese !== null && share(chinese, /[\u4e00-\u9fff]/u) > 0.9) {
        return chinese;
      }
    }
  } else {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  // A few damaged characters are better than no subtitles.
  return new TextDecoder().decode(bytes);
}
