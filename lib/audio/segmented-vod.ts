import type {
  AudioContainerFormat,
  AudioResourceKind,
} from "../../types/audio";
import { webOrigin } from "../permissions";
import {
  computeRms,
  DEFAULT_CHUNKING_OPTIONS,
  DEFAULT_TARGET_SAMPLE_RATE,
  MAX_AUDIO_INPUT_BYTES,
} from "../stt-poc/audio";
import {
  type AudioRendition,
  type AudioSelection,
  isAudioOnly,
  mayDecodeAudio,
  observedPositions,
  selectAudioRenditions,
} from "./audio-rendition";
import { decodeMediaSegment } from "./demuxed-source";
import { canonicalMediaPath } from "./detector";
import {
  hasMp4ProtectionBoxes,
  isKnownNonMediaText,
  isSafeDashManifest,
} from "./media-payload";
import { openRecordedMediaSource } from "./recorded-media";
import { isAudioDurationCompatible } from "./validation";
import {
  createWindowPlanner,
  type DecodedAudioWindow,
  MAX_WINDOWED_DURATION_MS,
  readSpokenProbeSamples,
  type WindowedAudioSource,
} from "./windowed-decoder";

export const VOD_SEGMENT_TIMEOUT_MS = 20_000;
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_SEGMENTS = 6_000;
const FINGERPRINT_SAMPLE_BYTES = 64 * 1024;

interface ByteSpan {
  readonly start: number;
  readonly end: number;
}

/** The header that the segments after it need to be decoded. */
export interface VodInitSegment {
  readonly url: string;
  readonly byteRange?: ByteSpan;
}

export interface VodSegmentItem {
  readonly index: number;
  readonly url: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly byteRange?: ByteSpan;
  /** Replaces the plan's header, after a change within the playlist. */
  readonly init?: VodInitSegment;
  /** The server has nothing here; the player skips it as well. */
  readonly gap?: boolean;
  /** Sound at the start of the segment that comes before the recording's zero. */
  readonly leadMs?: number;
}

export interface VodSegmentPlan {
  readonly format: "hls" | "dash";
  readonly manifestUrl: string;
  readonly initSegmentUrl?: string;
  readonly initByteRange?: ByteSpan;
  readonly segments: readonly VodSegmentItem[];
  readonly totalDurationMs: number;
  readonly mimeType?: string;
  /** Present for a broadcast that still goes on. */
  readonly live?: {
    /** Number of the first segment; the later ones count on from it. */
    readonly firstNumber: number;
    readonly targetDurationMs: number;
  };
}

export type ManifestParseResult =
  | { readonly ok: true; readonly kind: "media"; readonly plan: VodSegmentPlan }
  | { readonly ok: true; readonly kind: "master"; readonly variantUrl: string }
  /** One ordinary audio file, to be read like any other file. */
  | {
      readonly ok: true;
      readonly kind: "file";
      readonly url: string;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly errorKey:
        | "audioUnsupportedDrm"
        | "audioUnsupportedLive"
        | "audioUnsupportedStream"
        | "audioTrackChoiceNeeded"
        | "audioTooLong";
      readonly reason: string;
      /** Encrypted, and only a player that holds keys can play it. */
      readonly needsKeySystem?: boolean;
    };

const TRACK_CHOICE_NEEDED: ManifestParseResult = {
  ok: false,
  errorKey: "audioTrackChoiceNeeded",
  reason: "Several audio languages and nothing to tell which one is meant.",
};

function resolveHttpUrl(raw: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(raw.trim(), baseUrl);
    return webOrigin(resolved.href) ? resolved.href : null;
  } catch {
    return null;
  }
}

function parseHlsAttributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const colonIdx = line.indexOf(":");
  if (colonIdx < 0) return attrs;
  const body = line.slice(colonIdx + 1);
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let match: RegExpExecArray | null = regex.exec(body);
  while (match !== null) {
    const key = match[1];
    const val = match[3] !== undefined ? match[3] : (match[2] ?? "");
    if (key) attrs[key] = val.trim();
    match = regex.exec(body);
  }
  return attrs;
}

function parseHlsByteRange(
  raw: string,
  prevEnd: number,
): { start: number; end: number } | undefined {
  const match = /^(\d+)(?:@(\d+))?$/.exec(raw.trim());
  if (!match?.[1]) return undefined;
  const length = Number(match[1]);
  const offset = match[2] !== undefined ? Number(match[2]) : prevEnd;
  if (
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    return undefined;
  }
  return { start: offset, end: offset + length - 1 };
}

interface HlsVariant {
  readonly url: string;
  readonly bandwidth: number;
  readonly codecs: string;
  readonly audioGroup: string;
}

interface HlsAudioRendition extends AudioRendition {
  readonly group: string;
  /** Null when the sound is inside the variant's own segments. */
  readonly url: string | null;
}

/** Picks the playlist of a master playlist that carries the wanted sound. */
function selectHlsAudio(
  lines: readonly string[],
  manifestUrl: string,
  selection: AudioSelection,
): ManifestParseResult {
  const observed = observedPositions(selection);
  const variants: HlsVariant[] = [];
  const renditions: HlsAudioRendition[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = lines.slice(index + 1).find((next) => !next.startsWith("#"));
      const url = uri ? resolveHttpUrl(uri, manifestUrl) : null;
      if (!url) continue;
      const attrs = parseHlsAttributes(line);
      variants.push({
        url,
        bandwidth: Number(attrs.BANDWIDTH) || Number.POSITIVE_INFINITY,
        codecs: attrs.CODECS ?? "",
        audioGroup: attrs.AUDIO ?? "",
      });
    } else if (line.startsWith("#EXT-X-MEDIA:")) {
      const attrs = parseHlsAttributes(line);
      if ((attrs.TYPE ?? "").toUpperCase() !== "AUDIO") continue;
      const url = attrs.URI ? resolveHttpUrl(attrs.URI, manifestUrl) : null;
      if (attrs.URI && !url) continue;
      renditions.push({
        group: attrs["GROUP-ID"] ?? "",
        url,
        language: attrs.LANGUAGE ?? "",
        isDefault: attrs.DEFAULT === "YES",
        isSupplementary: /describes-video|commentary/i.test(
          attrs.CHARACTERISTICS ?? "",
        ),
        observedAt: url === null ? -1 : (observed.get(url) ?? -1),
      });
    }
  }
  variants.sort(
    (a, b) =>
      Number(isAudioOnly(b.codecs)) - Number(isAudioOnly(a.codecs)) ||
      a.bandwidth - b.bandwidth,
  );
  const lightestWith = (group: string) =>
    variants.find(
      (variant) =>
        variant.audioGroup === group && mayDecodeAudio(variant.codecs),
    );

  // The same sound can be offered in several groups, some of which Chrome
  // cannot decode. A group no variant uses is never played.
  const playable = renditions.filter(({ group }) => lightestWith(group));
  let chosen: readonly HlsAudioRendition[];
  try {
    chosen = playable.length
      ? selectAudioRenditions(playable, selection.language)
      : [];
  } catch {
    return TRACK_CHOICE_NEEDED;
  }
  const [rendition] = [...chosen].sort(
    (a, b) =>
      b.observedAt - a.observedAt ||
      (lightestWith(a.group)?.bandwidth ?? 0) -
        (lightestWith(b.group)?.bandwidth ?? 0),
  );
  const variantUrl = rendition
    ? (rendition.url ?? lightestWith(rendition.group)?.url)
    : (variants.find(({ codecs }) => mayDecodeAudio(codecs)) ?? variants[0])
        ?.url;
  if (!variantUrl) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "HLS master playlist has no accessible media variant.",
    };
  }
  return { ok: true, kind: "master", variantUrl };
}

/**
 * Parses a standards-based HLS playlist (Master or Media).
 * Strictly rejects encrypted playlists (`#EXT-X-KEY` != `NONE`) without
 * attempting any bypass, and live playlists (missing `#EXT-X-ENDLIST`) unless
 * the caller follows a broadcast.
 */
export function parseHlsManifest(
  text: string,
  manifestUrl: string,
  selection: AudioSelection = {},
  followsBroadcast = false,
): ManifestParseResult {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (!lines.some((l) => l.startsWith("#EXTM3U"))) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "Invalid HLS playlist header.",
    };
  }

  // Reject any DRM / encryption key immediately.
  const keys = lines
    .filter((line) => /^#EXT-X-(?:SESSION-)?KEY:/.test(line))
    .map(parseHlsAttributes)
    .filter(({ METHOD = "" }) => METHOD && METHOD.toUpperCase() !== "NONE");
  if (keys[0]) {
    return {
      ok: false,
      errorKey: "audioUnsupportedDrm",
      reason: `Encrypted HLS stream (${keys[0].METHOD?.toUpperCase()}) is unsupported.`,
      // A page can decrypt the "identity" format by itself, without the browser.
      needsKeySystem: keys.every(
        ({ KEYFORMAT = "identity" }) => KEYFORMAT.toLowerCase() !== "identity",
      ),
    };
  }

  if (lines.some((l) => l.startsWith("#EXT-X-STREAM-INF:"))) {
    return selectHlsAudio(lines, manifestUrl, selection);
  }

  // Media playlist MUST be on-demand (`#EXT-X-ENDLIST` present).
  const hasEndList = lines.some((l) => l === "#EXT-X-ENDLIST");
  const isLive = followsBroadcast && !hasEndList;
  if (!hasEndList && !isLive) {
    return {
      ok: false,
      errorKey: "audioUnsupportedLive",
      reason: "Live HLS stream without #EXT-X-ENDLIST is unsupported.",
    };
  }

  let init: VodInitSegment | undefined;
  let firstInit: VodInitSegment | undefined;
  let pendingDurationMs = 0;
  let pendingGap = false;
  let pendingByteRange: { start: number; end: number } | undefined;
  let prevRangeEnd = 0;
  let cursorMs = 0;
  const segments: VodSegmentItem[] = [];

  for (const line of lines) {
    if (line.startsWith("#EXT-X-MAP:")) {
      const attrs = parseHlsAttributes(line);
      if (attrs.URI) {
        const resolved = resolveHttpUrl(attrs.URI, manifestUrl);
        if (resolved) {
          const byteRange = attrs.BYTERANGE
            ? parseHlsByteRange(attrs.BYTERANGE, 0)
            : undefined;
          init = { url: resolved, ...(byteRange ? { byteRange } : {}) };
          if (segments.length === 0) firstInit = init;
        }
      }
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const durStr = line.slice(8).split(",", 1)[0]?.trim() ?? "";
      const sec = Number.parseFloat(durStr);
      pendingDurationMs = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
      continue;
    }
    if (line === "#EXT-X-GAP") {
      pendingGap = true;
      continue;
    }
    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      pendingByteRange = parseHlsByteRange(line.slice(17), prevRangeEnd);
      if (pendingByteRange) prevRangeEnd = pendingByteRange.end + 1;
      continue;
    }
    if (line.startsWith("#")) continue;

    if (pendingDurationMs <= 0) continue;
    const segUrl = resolveHttpUrl(line, manifestUrl);
    if (!segUrl) continue;

    // Rounded from the exact sum, so a long playlist does not drift.
    const startMs = Math.round(cursorMs);
    const endMs = Math.round(cursorMs + pendingDurationMs);
    segments.push({
      index: segments.length,
      url: segUrl,
      startMs,
      endMs,
      durationMs: Math.max(1, endMs - startMs),
      ...(pendingByteRange ? { byteRange: pendingByteRange } : {}),
      ...(init && init !== firstInit ? { init } : {}),
      ...(pendingGap ? { gap: true } : {}),
    });
    cursorMs += pendingDurationMs;
    pendingDurationMs = 0;
    pendingGap = false;
    pendingByteRange = undefined;
    if (segments.length > MAX_SEGMENTS) {
      return {
        ok: false,
        errorKey: "audioTooLong",
        reason: "HLS playlist exceeds the segment processing limit.",
      };
    }
  }

  if (segments.length === 0 || cursorMs <= 0) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "HLS playlist contained no decodable segments.",
    };
  }
  if (cursorMs > MAX_WINDOWED_DURATION_MS && !isLive) {
    return {
      ok: false,
      errorKey: "audioTooLong",
      reason: "HLS VOD duration exceeds maximum local processing duration.",
    };
  }

  return {
    ok: true,
    kind: "media",
    plan: {
      format: "hls",
      manifestUrl,
      ...(firstInit ? { initSegmentUrl: firstInit.url } : {}),
      ...(firstInit?.byteRange ? { initByteRange: firstInit.byteRange } : {}),
      segments,
      totalDurationMs: Math.round(cursorMs),
      ...(isLive
        ? {
            live: {
              firstNumber: tagNumber(lines, "#EXT-X-MEDIA-SEQUENCE:") ?? 0,
              targetDurationMs:
                (tagNumber(lines, "#EXT-X-TARGETDURATION:") ?? 6) * 1000,
            },
          }
        : {}),
    },
  };
}

function tagNumber(lines: readonly string[], tag: string): number | null {
  const line = lines.find((each) => each.startsWith(tag));
  const value = line ? Number.parseInt(line.slice(tag.length), 10) : Number.NaN;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function parseIso8601DurationMs(raw: string | undefined): number {
  if (!raw) return 0;
  const match =
    /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(
      raw.trim(),
    );
  if (!match) return 0;
  const h = match[1] ? Number.parseFloat(match[1]) : 0;
  const m = match[2] ? Number.parseFloat(match[2]) : 0;
  const s = match[3] ? Number.parseFloat(match[3]) : 0;
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&amp;": "&",
};

/** Signed addresses contain "&", which XML writes as "&amp;". */
function decodeXmlText(text: string): string {
  return text.replace(
    /&(?:lt|gt|quot|apos|amp);/g,
    (entity) => XML_ENTITIES[entity] ?? entity,
  );
}

function getXmlAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(tag);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : decodeXmlText(value);
}

function openingTag(block: string): string {
  return /^<[^>]*>/.exec(block)?.[0] ?? "";
}

/** Whole elements of one name, outermost only, whether or not self-closing. */
function extractXmlTagBlocks(xml: string, tagName: string): string[] {
  const tag = new RegExp(
    `<(/?)${tagName}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*>`,
    "gi",
  );
  const blocks: string[] = [];
  let depth = 0;
  let start = 0;
  for (const match of xml.matchAll(tag)) {
    const end = match.index + match[0].length;
    if (match[1]) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) blocks.push(xml.slice(start, end));
    } else if (/\/\s*>$/.test(match[0])) {
      if (depth === 0) blocks.push(match[0]);
    } else {
      if (depth === 0) start = match.index;
      depth += 1;
    }
  }
  return blocks;
}

/** The element without its children of one name, which have their own values. */
function withoutChildren(block: string, childTag: string): string {
  return extractXmlTagBlocks(block, childTag).reduce(
    (rest, child) => rest.replace(child, () => ""),
    block,
  );
}

function extractDirectChildText(
  parentBlock: string,
  childTag: string,
): string | undefined {
  const openEnd = parentBlock.indexOf(">") + 1;
  const closeStart = parentBlock.lastIndexOf("</");
  if (openEnd <= 0 || closeStart < openEnd) return undefined;
  const body = parentBlock.slice(openEnd, closeStart);
  const token = /<\/?([A-Za-z_][\w:.-]*)\b[^>]*>/g;
  const targetName = childTag.toLowerCase();
  let depth = 0;
  let match: RegExpExecArray | null = token.exec(body);
  while (match) {
    const rawTag = match[1] ?? "";
    const localName = (rawTag.split(":").at(-1) ?? rawTag).toLowerCase();
    const tagText = match[0] ?? "";
    const isClosing = tagText.startsWith("</");
    const isSelfClosing = /\/\s*>$/.test(tagText);
    if (isClosing) {
      depth = Math.max(0, depth - 1);
    } else {
      if (depth === 0 && localName === targetName) {
        if (isSelfClosing) return undefined;
        const rest = body.slice(token.lastIndex);
        const escapedName = rawTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const closingTag = new RegExp(`<\\/${escapedName}\\s*>`, "i");
        const closingMatch = closingTag.exec(rest);
        return closingMatch
          ? decodeXmlText(rest.slice(0, closingMatch.index).trim())
          : undefined;
      }
      if (!isSelfClosing) depth += 1;
    }
    match = token.exec(body);
  }
  return undefined;
}

function parseDashByteRange(raw: string | undefined): ByteSpan | undefined {
  const match = /^(\d+)-(\d+)$/.exec(raw?.trim() ?? "");
  const [start, end] = [Number(match?.[1]), Number(match?.[2])];
  return match && Number.isSafeInteger(end) && start <= end
    ? { start, end }
    : undefined;
}

function applyDashTemplate(
  template: string,
  vars: { repId: string; bandwidth: number; number?: number; time?: number },
): string {
  return template
    .replace(/\$RepresentationID\$/g, vars.repId)
    .replace(
      /\$(Bandwidth|Number|Time)(?:%0?(\d*)[diu])?\$/g,
      (_match, name: "Bandwidth" | "Number" | "Time", width?: string) =>
        String(
          { Bandwidth: vars.bandwidth, Number: vars.number, Time: vars.time }[
            name
          ] ?? 0,
        ).padStart(Number(width || 0), "0"),
    )
    .replace(/\$\$/g, "$");
}

/**
 * Parses a standards-based static MPEG-DASH MPD manifest for unencrypted
 * on-demand audio extraction. Strictly rejects DRM (`<ContentProtection`) and
 * live streams (`type="dynamic"`).
 */
export function parseDashManifest(
  xmlText: string,
  manifestUrl: string,
  selection: AudioSelection = {},
): ManifestParseResult {
  if (!isSafeDashManifest(xmlText, MAX_MANIFEST_BYTES)) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "Invalid DASH MPD manifest.",
    };
  }
  if (/<ContentProtection\b|cenc:default_KID/i.test(xmlText)) {
    return {
      ok: false,
      errorKey: "audioUnsupportedDrm",
      reason: "DRM-protected DASH manifest is unsupported.",
      needsKeySystem: true,
    };
  }
  const mpdOpen = /<MPD\b[^>]*>/i.exec(xmlText)?.[0] ?? "";
  const mpdType = (getXmlAttr(mpdOpen, "type") ?? "static").toLowerCase();
  if (mpdType === "dynamic") {
    return {
      ok: false,
      errorKey: "audioUnsupportedLive",
      reason: "Dynamic/live DASH manifest is unsupported.",
    };
  }

  const mpdDurationMs = parseIso8601DurationMs(
    getXmlAttr(mpdOpen, "mediaPresentationDuration"),
  );
  const mpdBlock = extractXmlTagBlocks(xmlText, "MPD")[0] ?? xmlText;
  const topBaseText = extractDirectChildText(mpdBlock, "BaseURL");
  const mpdBaseUrl = topBaseText
    ? (resolveHttpUrl(topBaseText, manifestUrl) ?? manifestUrl)
    : manifestUrl;

  const periodBlocks = extractXmlTagBlocks(mpdBlock, "Period");
  if (periodBlocks.length > 1) {
    // Reading only the first part would pass for the whole video.
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "DASH manifests with several periods are unsupported.",
    };
  }
  const periodBlock = periodBlocks[0] ?? "";
  const periodOpen = openingTag(periodBlock);
  const periodStartMs = parseIso8601DurationMs(getXmlAttr(periodOpen, "start"));
  const periodDurationMs =
    parseIso8601DurationMs(getXmlAttr(periodOpen, "duration")) ||
    Math.max(0, mpdDurationMs - periodStartMs);
  const periodBaseText = periodBlock
    ? extractDirectChildText(periodBlock, "BaseURL")
    : undefined;
  const periodBaseUrl = periodBaseText
    ? (resolveHttpUrl(periodBaseText, mpdBaseUrl) ?? mpdBaseUrl)
    : mpdBaseUrl;
  const audioSets = extractXmlTagBlocks(
    periodBlock || mpdBlock,
    "AdaptationSet",
  ).filter((block) => {
    const open = openingTag(block);
    return (
      (getXmlAttr(open, "contentType") ?? "").toLowerCase() === "audio" ||
      (getXmlAttr(open, "mimeType") ?? "").toLowerCase().startsWith("audio/") ||
      /mimeType\s*=\s*["']audio\//i.test(block)
    );
  });
  const period = {
    shell: withoutChildren(periodBlock, "AdaptationSet"),
    manifestUrl,
    baseUrl: periodBaseUrl,
    startMs: periodStartMs,
    durationMs: periodDurationMs,
  };
  const observed = observedPositions(selection);
  const tracks = audioSets.map((block): DashAudioTrack => {
    const roles = extractXmlTagBlocks(block, "Role").map((role) =>
      (getXmlAttr(role, "value") ?? "").toLowerCase(),
    );
    const plan = dashPlanFor(block, period);
    return {
      plan,
      language: getXmlAttr(openingTag(block), "lang") ?? "",
      isDefault: roles.includes("main"),
      isSupplementary: roles.some((role) =>
        /^(?:commentary|description|emergency|karaoke|enhanced-audio-intelligibility)$/.test(
          role,
        ),
      ),
      // Which quality the player uses does not matter, only which track.
      observedAt:
        audioSets.length > 1 && observed.size > 0
          ? Math.max(
              ...extractXmlTagBlocks(block, "Representation").map(
                (representation) =>
                  lastRequestedAt(
                    dashPlanFor(block, period, representation),
                    observed,
                  ),
              ),
            )
          : -1,
    };
  });
  // A track that cannot be read is no reason to fail when another one can.
  const readable = tracks.filter(({ plan }) => plan.ok);
  if (readable.length === 0) {
    return (
      tracks[0]?.plan ?? {
        ok: false,
        errorKey: "audioUnsupportedStream",
        reason: "DASH manifest has no accessible audio AdaptationSet.",
      }
    );
  }
  try {
    const chosen = selectAudioRenditions(readable, selection.language);
    const [track] = [...chosen].sort((a, b) => b.observedAt - a.observedAt);
    return track?.plan ?? TRACK_CHOICE_NEEDED;
  } catch {
    return TRACK_CHOICE_NEEDED;
  }
}

interface DashAudioTrack extends AudioRendition {
  readonly plan: ManifestParseResult;
}

interface DashPeriod {
  /** The period without its tracks, for what it states for all of them. */
  readonly shell: string;
  readonly manifestUrl: string;
  readonly baseUrl: string;
  readonly startMs: number;
  readonly durationMs: number;
}

function lastRequestedAt(
  parsed: ManifestParseResult,
  observed: ReadonlyMap<string, number>,
): number {
  if (!parsed.ok || parsed.kind === "master") return -1;
  const urls =
    parsed.kind === "file"
      ? [parsed.url]
      : [
          parsed.plan.initSegmentUrl ?? "",
          ...parsed.plan.segments.map(({ url }) => url),
        ];
  return urls.reduce(
    (last, url) => Math.max(last, observed.get(url) ?? -1),
    -1,
  );
}

/** Reads the segment layout of one audio track, in its lightest quality. */
function dashPlanFor(
  audioSet: string,
  period: DashPeriod,
  representation?: string,
): ManifestParseResult {
  const { manifestUrl, durationMs: periodDurationMs } = period;
  const setOpen = openingTag(audioSet);
  const setMime = getXmlAttr(setOpen, "mimeType") ?? "";
  const setCodecs = getXmlAttr(setOpen, "codecs");
  const setBaseText = extractDirectChildText(audioSet, "BaseURL");
  const setBaseUrl = setBaseText
    ? (resolveHttpUrl(setBaseText, period.baseUrl) ?? period.baseUrl)
    : period.baseUrl;
  const bandwidthOf = (block: string) =>
    Number(getXmlAttr(openingTag(block), "bandwidth")) ||
    Number.POSITIVE_INFINITY;
  const chosenRep =
    representation ??
    extractXmlTagBlocks(audioSet, "Representation")
      .filter((block) =>
        mayDecodeAudio(getXmlAttr(openingTag(block), "codecs") ?? setCodecs),
      )
      .sort((a, b) => bandwidthOf(a) - bandwidthOf(b))[0];
  if (chosenRep === undefined) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "DASH audio has no representation with a supported codec.",
    };
  }
  const repOpen = openingTag(chosenRep);
  const repId = getXmlAttr(repOpen, "id") ?? "audio";
  const bandwidth = Number(getXmlAttr(repOpen, "bandwidth")) || 0;
  const repMime = getXmlAttr(repOpen, "mimeType") ?? setMime;
  const repBaseText = extractDirectChildText(chosenRep, "BaseURL");
  const effectiveBase = repBaseText
    ? (resolveHttpUrl(repBaseText, setBaseUrl) ?? setBaseUrl)
    : setBaseUrl;

  // What a quality does not state itself holds for its whole track or period.
  const levels = [
    chosenRep,
    withoutChildren(audioSet, "Representation"),
    period.shell,
  ];
  const templates = levels.flatMap((level) =>
    extractXmlTagBlocks(level, "SegmentTemplate").slice(0, 1),
  );
  const segListBlock = levels.flatMap((level) =>
    extractXmlTagBlocks(level, "SegmentList"),
  )[0];

  const segments: VodSegmentItem[] = [];
  let initSegmentUrl: string | undefined;
  let initByteRange: ByteSpan | undefined;
  let totalDurationMs = 0;

  if (templates.length > 0) {
    const templateAttr = (name: string) =>
      templates
        .map((template) => getXmlAttr(openingTag(template), name))
        .find((value) => value !== undefined);
    const timescale = Math.max(1, Number(templateAttr("timescale") ?? "1"));
    const startNumber = Math.max(0, Number(templateAttr("startNumber") ?? "1"));
    const offsetTicks =
      Number(templateAttr("presentationTimeOffset") ?? "0") || 0;
    const initTmpl = templateAttr("initialization");
    const mediaTmpl = templateAttr("media");
    if (initTmpl) {
      const resolvedInit = resolveHttpUrl(
        applyDashTemplate(initTmpl, { repId, bandwidth }),
        effectiveBase,
      );
      if (resolvedInit) initSegmentUrl = resolvedInit;
    }

    if (mediaTmpl) {
      const timelineBlock = templates.flatMap((template) =>
        extractXmlTagBlocks(template, "SegmentTimeline"),
      )[0];
      if (timelineBlock) {
        const sNodes = extractXmlTagBlocks(timelineBlock, "S");
        let curTicks = 0;
        let segNum = startNumber;
        let invalidTimeline = false;
        let exceededSegmentLimit = false;
        for (let nodeIndex = 0; nodeIndex < sNodes.length; nodeIndex += 1) {
          const sNode = sNodes[nodeIndex];
          if (!sNode) continue;
          const tAttr = getXmlAttr(sNode, "t");
          const dAttr = getXmlAttr(sNode, "d");
          const rAttr = getXmlAttr(sNode, "r");
          if (tAttr !== undefined) curTicks = Number(tAttr);
          const dTicks = Number(dAttr ?? "0");
          const repeat = Number(rAttr ?? "0");
          if (
            !Number.isFinite(dTicks) ||
            dTicks <= 0 ||
            !Number.isFinite(curTicks) ||
            !Number.isInteger(repeat) ||
            repeat < -1
          ) {
            invalidTimeline = true;
            break;
          }

          let boundaryTicks: number | null = null;
          let repeatCount = repeat;
          if (repeat === -1) {
            const nextExplicitStart = sNodes
              .slice(nodeIndex + 1)
              .map((nextNode) => getXmlAttr(nextNode, "t"))
              .find((value) => value !== undefined);
            boundaryTicks = nextExplicitStart
              ? Number(nextExplicitStart)
              : periodDurationMs > 0
                ? offsetTicks +
                  Math.round((periodDurationMs * timescale) / 1000)
                : null;
            if (
              boundaryTicks === null ||
              !Number.isFinite(boundaryTicks) ||
              boundaryTicks <= curTicks
            ) {
              invalidTimeline = true;
              break;
            }
            repeatCount = Math.max(
              0,
              Math.ceil((boundaryTicks - curTicks) / dTicks) - 1,
            );
          }

          if (segments.length + repeatCount + 1 > MAX_SEGMENTS) {
            exceededSegmentLimit = true;
            break;
          }

          for (let r = 0; r <= repeatCount; r += 1) {
            // Media time may begin anywhere; the player shows it from zero.
            const rawStartMs =
              period.startMs +
              Math.round(((curTicks - offsetTicks) / timescale) * 1000);
            const startMs = Math.max(0, rawStartMs);
            const leadMs = startMs - rawStartMs;
            const endTicks =
              boundaryTicks === null
                ? curTicks + dTicks
                : Math.min(curTicks + dTicks, boundaryTicks);
            const durMs = Math.round(
              ((endTicks - curTicks) / timescale) * 1000,
            );
            if (durMs <= 0) {
              invalidTimeline = true;
              break;
            }
            const segUrl = resolveHttpUrl(
              applyDashTemplate(mediaTmpl, {
                repId,
                bandwidth,
                number: segNum,
                time: curTicks,
              }),
              effectiveBase,
            );
            const endMs = rawStartMs + durMs;
            if (segUrl && endMs > 0) {
              segments.push({
                index: segments.length,
                url: segUrl,
                startMs,
                endMs,
                durationMs: endMs - startMs,
                ...(leadMs > 0 ? { leadMs } : {}),
              });
            }
            curTicks += dTicks;
            segNum += 1;
            totalDurationMs = Math.max(totalDurationMs, endMs);
          }
          if (invalidTimeline || exceededSegmentLimit) break;
        }
        if (invalidTimeline) {
          return {
            ok: false,
            errorKey: "audioUnsupportedStream",
            reason:
              "DASH SegmentTimeline repeat cannot be bounded to the static period.",
          };
        }
        if (exceededSegmentLimit) {
          return {
            ok: false,
            errorKey: "audioTooLong",
            reason:
              "DASH SegmentTimeline exceeds the segment processing limit.",
          };
        }
      } else {
        const durationTicks = Number(templateAttr("duration") ?? "0");
        if (durationTicks > 0 && periodDurationMs > 0) {
          const segDurMs = (durationTicks / timescale) * 1000;
          // Rounding in the stated length must not ask for one more segment.
          const count = Math.ceil(periodDurationMs / segDurMs - 0.001);
          if (count > MAX_SEGMENTS) {
            return {
              ok: false,
              errorKey: "audioTooLong",
              reason: "DASH audio exceeds the segment processing limit.",
            };
          }
          for (let i = 0; i < count; i += 1) {
            const startMs = period.startMs + Math.round(i * segDurMs);
            const endMs =
              period.startMs +
              Math.min(periodDurationMs, Math.round((i + 1) * segDurMs));
            const segUrl = resolveHttpUrl(
              applyDashTemplate(mediaTmpl, {
                repId,
                bandwidth,
                number: startNumber + i,
                time: i * durationTicks,
              }),
              effectiveBase,
            );
            if (segUrl) {
              segments.push({
                index: segments.length,
                url: segUrl,
                startMs,
                endMs,
                durationMs: Math.max(1, endMs - startMs),
              });
            }
          }
          totalDurationMs = period.startMs + periodDurationMs;
        }
      }
    }
  } else if (segListBlock) {
    const listOpen = openingTag(segListBlock);
    const timescale = Math.max(
      1,
      Number(getXmlAttr(listOpen, "timescale") ?? "1"),
    );
    const durationTicks = Number(getXmlAttr(listOpen, "duration") ?? "0");
    const segDurMs =
      durationTicks > 0 ? (durationTicks / timescale) * 1000 : 4_000;
    const initNode = extractXmlTagBlocks(segListBlock, "Initialization")[0];
    if (initNode) {
      // Without an address of its own, a part lies in the track's one file.
      initSegmentUrl =
        resolveHttpUrl(
          getXmlAttr(initNode, "sourceURL") ?? "",
          effectiveBase,
        ) ?? undefined;
      initByteRange = parseDashByteRange(getXmlAttr(initNode, "range"));
    }
    const segUrls = extractXmlTagBlocks(segListBlock, "SegmentURL");
    if (segUrls.length > MAX_SEGMENTS) {
      return {
        ok: false,
        errorKey: "audioTooLong",
        reason: "DASH audio exceeds the segment processing limit.",
      };
    }
    for (const [index, node] of segUrls.entries()) {
      const media = getXmlAttr(node, "media");
      const byteRange = parseDashByteRange(getXmlAttr(node, "mediaRange"));
      const segUrl = resolveHttpUrl(media ?? "", effectiveBase);
      if (!segUrl || (!media && !byteRange)) continue;
      const startMs = period.startMs + Math.round(index * segDurMs);
      const endMs = period.startMs + Math.round((index + 1) * segDurMs);
      segments.push({
        index: segments.length,
        url: segUrl,
        startMs,
        endMs,
        durationMs: endMs - startMs,
        ...(byteRange ? { byteRange } : {}),
      });
    }
    totalDurationMs = periodDurationMs
      ? period.startMs + periodDurationMs
      : (segments.at(-1)?.endMs ?? 0);
  } else if (repBaseText && effectiveBase !== manifestUrl) {
    // The whole track is one file, with its own index inside.
    return {
      ok: true,
      kind: "file",
      url: effectiveBase,
      durationMs: period.startMs + periodDurationMs,
    };
  }

  if (segments.length === 0 || totalDurationMs <= 0) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "DASH manifest contained no addressable audio segments.",
    };
  }
  if (totalDurationMs > MAX_WINDOWED_DURATION_MS) {
    return {
      ok: false,
      errorKey: "audioTooLong",
      reason: "DASH VOD duration exceeds maximum local processing duration.",
    };
  }

  return {
    ok: true,
    kind: "media",
    plan: {
      format: "dash",
      manifestUrl,
      ...(initSegmentUrl ? { initSegmentUrl } : {}),
      ...(initByteRange ? { initByteRange } : {}),
      segments,
      totalDurationMs,
      ...(repMime ? { mimeType: repMime } : {}),
    },
  };
}

export async function fetchBoundedBytes(
  url: string,
  options: {
    readonly signal?: AbortSignal;
    readonly maxBytes: number;
    readonly byteRange?: { readonly start: number; readonly end: number };
    readonly fetchImpl?: typeof fetch;
    readonly authorizeUrl: (url: string) => Promise<boolean>;
  },
): Promise<{ readonly bytes: Uint8Array; readonly finalUrl: string }> {
  if (!webOrigin(url)) throw new Error("invalidUrl");
  if (!(await options.authorizeUrl(url))) throw new Error("permissionDenied");
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, VOD_SEGMENT_TIMEOUT_MS);

  try {
    const fetchFn = options.fetchImpl ?? fetch;
    const headers: Record<string, string> = {};
    if (options.byteRange) {
      headers.Range = `bytes=${options.byteRange.start}-${options.byteRange.end}`;
    }
    const resp = await fetchFn(url, {
      method: "GET",
      referrerPolicy: "no-referrer",
      credentials: "omit",
      redirect: "follow",
      cache: "no-store",
      headers,
      signal: controller.signal,
    });
    const finalUrl = resp.url || url;
    if (
      !webOrigin(finalUrl) ||
      (finalUrl !== url && !(await options.authorizeUrl(finalUrl)))
    ) {
      await resp.body?.cancel();
      throw new Error("permissionDenied");
    }
    if (!resp.ok) throw new Error(`http${resp.status}`);
    // A server that ignores Range returns the whole file: cut out the segment.
    const slice = (bytes: Uint8Array): Uint8Array =>
      options.byteRange && resp.status === 200
        ? bytes.slice(options.byteRange.start, options.byteRange.end + 1)
        : bytes;
    if (!resp.body) {
      const ab = await resp.arrayBuffer();
      if (ab.byteLength > options.maxBytes) throw new Error("audioTooLarge");
      return { bytes: slice(new Uint8Array(ab)), finalUrl };
    }
    const reader = resp.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    const neededBytes =
      options.byteRange && resp.status === 200
        ? options.byteRange.end + 1
        : Number.POSITIVE_INFINITY;
    while (true) {
      if (total >= neededBytes) {
        await reader.cancel();
        break;
      }
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new Error("audioTooLarge");
      }
      parts.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.byteLength;
    }
    return { bytes: slice(out), finalUrl };
  } catch (error) {
    if (options.signal?.aborted) throw new Error("audioCancelled");
    if (timedOut) throw new Error("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Decoded segments at a window's edge also belong to the next window. */
const KEPT_SEGMENTS_MS = 40_000;

/**
 * Wraps a validated, unencrypted on-demand HLS or DASH segment plan as a
 * bounded `WindowedAudioSource`. Fetches only the segments that a window needs
 * and keeps the decoded sound of the last few in memory.
 */
export function createSegmentedVodWindowedSource(
  plan: VodSegmentPlan,
  meta: {
    readonly id: string;
    readonly name: string;
    readonly format: AudioContainerFormat;
    readonly kind: AudioResourceKind;
    readonly pageOrigin?: string;
    readonly timelineOffsetMs?: number;
  },
  options: {
    readonly targetSampleRate?: number;
    readonly silenceThresholdRms?: number;
    readonly decodeSegment?: typeof decodeMediaSegment;
    /** Chooses among several languages inside one segment. */
    readonly sourceLanguage?: string;
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
    readonly authorizeUrl: (url: string) => Promise<boolean>;
  },
): WindowedAudioSource {
  const targetRate = options.targetSampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  const silenceThresholdRms =
    options.silenceThresholdRms ?? DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
  const { windows, planWindow } = createWindowPlanner(plan.totalDurationMs);
  const planInit: VodInitSegment | undefined = plan.initSegmentUrl
    ? {
        url: plan.initSegmentUrl,
        ...(plan.initByteRange ? { byteRange: plan.initByteRange } : {}),
      }
    : undefined;
  let currentInit: { readonly key: string; readonly bytes: Uint8Array } | null =
    null;
  let released = false;

  /** Playback moves forward, so only the header last used is kept. */
  const readInit = async (
    init: VodInitSegment | undefined,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> => {
    if (!init) return null;
    const key = `${init.url}#${init.byteRange?.start ?? 0}`;
    if (currentInit?.key === key) return currentInit.bytes;
    const { bytes } = await fetchBoundedBytes(init.url, {
      maxBytes: Math.min(4 * 1024 * 1024, MAX_AUDIO_INPUT_BYTES),
      signal,
      ...(init.byteRange ? { byteRange: init.byteRange } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      authorizeUrl: options.authorizeUrl,
    });
    if (hasMp4ProtectionBoxes(bytes)) throw new Error("audioUnsupportedDrm");
    currentInit = { key, bytes };
    return bytes;
  };

  /** Sound of recently read segments, oldest first. */
  const kept = new Map<VodSegmentItem, Float32Array>();
  const keep = (segment: VodSegmentItem, pcm: Float32Array) => {
    kept.set(segment, pcm);
    let keptMs = 0;
    for (const { durationMs } of kept.keys()) keptMs += durationMs;
    for (const [oldest, samples] of kept) {
      if (oldest === segment || keptMs <= KEPT_SEGMENTS_MS) break;
      samples.fill(0);
      kept.delete(oldest);
      keptMs -= oldest.durationMs;
    }
  };

  const readSegment = async (
    segment: VodSegmentItem,
    signal: AbortSignal,
  ): Promise<Float32Array> => {
    const known = kept.get(segment);
    if (known) return known;
    const init = await readInit(segment.init ?? planInit, signal);
    const { bytes } = await fetchBoundedBytes(segment.url, {
      maxBytes: MAX_AUDIO_INPUT_BYTES,
      signal,
      ...(segment.byteRange ? { byteRange: segment.byteRange } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      authorizeUrl: options.authorizeUrl,
    });
    if (isKnownNonMediaText(bytes)) throw new Error("mediaNotAudio");
    const media = new Uint8Array((init?.byteLength ?? 0) + bytes.byteLength);
    if (init) media.set(init, 0);
    media.set(bytes, init?.byteLength ?? 0);
    const leadMs = segment.leadMs ?? 0;
    const pcm = await (options.decodeSegment ?? decodeMediaSegment)(
      media,
      segment.durationMs + leadMs,
      targetRate,
      signal,
      options.sourceLanguage,
    );
    media.fill(0);
    bytes.fill(0);
    const heard = pcm.subarray(Math.round((leadMs / 1000) * targetRate));
    if (released || signal.aborted) {
      pcm.fill(0);
      throw new Error("audioCancelled");
    }
    keep(segment, heard);
    return heard;
  };

  const readRange = async (
    startMs: number,
    endMs: number,
    signal?: AbortSignal,
  ): Promise<Float32Array> => {
    const toSamples = (ms: number) => Math.round((ms / 1000) * targetRate);
    const joined = new Float32Array(toSamples(endMs - startMs));
    // `AbortSignal.any` needs Chrome 116.
    const reading = new AbortController();
    const stop = () => reading.abort();
    const signals = [options.signal, signal];
    for (const each of signals) {
      each?.addEventListener("abort", stop, { once: true });
      if (each?.aborted) stop();
    }
    try {
      for (const segment of plan.segments) {
        if (segment.gap || segment.endMs <= startMs) continue;
        if (segment.startMs >= endMs) break;
        const heard = await readSegment(segment, reading.signal);
        // Place by playlist time so one short segment cannot shift later cues.
        const at = toSamples(segment.startMs - startMs);
        const from = Math.max(0, -at);
        const to = Math.max(0, at);
        if (from >= heard.length || to >= joined.length) continue;
        joined.set(heard.subarray(from, from + joined.length - to), to);
      }
      return joined;
    } finally {
      for (const each of signals) each?.removeEventListener("abort", stop);
    }
  };

  return {
    meta: {
      id: meta.id,
      sourceType: "detected-resource",
      name: meta.name,
      format: meta.format,
      kind: meta.kind,
      ...(meta.pageOrigin ? { pageOrigin: meta.pageOrigin } : {}),
      timelineOffsetMs: meta.timelineOffsetMs ?? 0,
      durationMs: plan.totalDurationMs,
      sampleRate: targetRate,
      byteLength: 0,
      decodingStrategy: "demuxed-windowed",
    },
    windows,
    planWindow,
    async decodeWindow(index, signal) {
      const window = windows[index];
      if (!window) {
        throw new RangeError(`VOD window index out of bounds: ${index}`);
      }
      const samples = await readRange(
        window.sourceStartMs,
        window.sourceEndMs,
        signal,
      );
      const rms = computeRms(samples);
      return {
        ...window,
        samples,
        sampleRate: targetRate,
        rms,
        isSilence: rms < silenceThresholdRms,
        ownsSamples: true,
      };
    },
    async readProbeSamples(
      maxSeconds = 30,
      startMs = 0,
    ): Promise<Float32Array> {
      return readSpokenProbeSamples(
        readRange,
        plan.totalDurationMs,
        targetRate,
        Math.max(1, maxSeconds),
        silenceThresholdRms,
        startMs,
      );
    },
    releaseWindow(win: DecodedAudioWindow): void {
      if (!win.ownsSamples) return;
      try {
        win.samples.fill(0);
      } catch {
        // Ignore detached buffer.
      }
    },
    releaseAll(): void {
      released = true;
      for (const samples of kept.values()) samples.fill(0);
      kept.clear();
      currentInit?.bytes.fill(0);
      currentInit = null;
    },
  };
}

export interface VodLoadOptions {
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly authorizeUrl: (url: string) => Promise<boolean>;
  readonly selection?: AudioSelection;
}

type VodPlan =
  | { readonly kind: "segments"; readonly plan: VodSegmentPlan }
  | {
      readonly kind: "file";
      readonly url: string;
      readonly durationMs: number;
    };

/** Loads one manifest, following at most one HLS master -> media playlist hop. */
const NEEDS_KEY_SYSTEM = "needs-key-system";

async function loadVodPlan(
  manifestUrl: string,
  kind: AudioResourceKind,
  options: VodLoadOptions,
): Promise<{
  readonly media: VodPlan;
  readonly masterText: string | null;
  /** Where the manifest was found; its relative addresses start there. */
  readonly baseUrl: string;
}> {
  const fetchText = async (url: string) => {
    const { bytes, finalUrl } = await fetchBoundedBytes(url, {
      ...options,
      maxBytes: MAX_MANIFEST_BYTES,
    });
    return { text: new TextDecoder().decode(bytes), finalUrl };
  };
  const { text, finalUrl: baseUrl } = await fetchText(manifestUrl);
  let parsed =
    kind === "hls-manifest"
      ? parseHlsManifest(text, baseUrl, options.selection)
      : parseDashManifest(text, baseUrl, options.selection);
  let masterText: string | null = kind === "dash-manifest" ? text : null;
  if (parsed.ok && parsed.kind === "master") {
    masterText = text;
    const media = await fetchText(parsed.variantUrl);
    parsed = parseHlsManifest(media.text, media.finalUrl);
  }
  if (!parsed.ok) {
    throw new Error(
      parsed.errorKey,
      parsed.needsKeySystem ? { cause: NEEDS_KEY_SYSTEM } : undefined,
    );
  }
  if (parsed.kind === "master") throw new Error("audioUnsupportedStream");
  return {
    media:
      parsed.kind === "file"
        ? { kind: "file", url: parsed.url, durationMs: parsed.durationMs }
        : { kind: "segments", plan: parsed.plan },
    masterText,
    baseUrl,
  };
}

export interface ManifestSubtitleRendition {
  readonly url: string;
  readonly manifestUrl: string;
  readonly label: string;
  readonly language: string;
  readonly isDefault: boolean;
  readonly format: "vtt" | "ttml" | "xml" | "unknown";
}

/**
 * Extracts explicit subtitle renditions declared inside an HLS master playlist
 * (`#EXT-X-MEDIA:TYPE=SUBTITLES`) or static DASH MPD (`AdaptationSet` with
 * `contentType="text"` or `mimeType` text/vtt / application/ttml+xml).
 */
export function extractManifestSubtitleRenditions(
  manifestText: string,
  manifestUrl: string,
  kind: "hls-manifest" | "dash-manifest",
): ManifestSubtitleRendition[] {
  const results: ManifestSubtitleRendition[] = [];
  const seen = new Set<string>();
  if (kind === "hls-manifest") {
    const lines = manifestText
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      if (!line.startsWith("#EXT-X-MEDIA:")) continue;
      const attrs = parseHlsAttributes(line);
      if ((attrs.TYPE ?? "").toUpperCase() !== "SUBTITLES") continue;
      if (!attrs.URI) continue;
      const resolved = resolveHttpUrl(attrs.URI, manifestUrl);
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      results.push({
        url: resolved,
        manifestUrl,
        label: (attrs.NAME || attrs.LANGUAGE || "Subtitles").slice(0, 80),
        language: (attrs.LANGUAGE ?? "").slice(0, 32),
        isDefault: attrs.DEFAULT === "YES",
        // A playlist of WebVTT files, which are joined when they are read.
        format: /\.(?:vtt|webvtt|m3u8)(?:[?#]|$)/i.test(resolved)
          ? "vtt"
          : "unknown",
      });
    }
    return results;
  }

  if (!isSafeDashManifest(manifestText, MAX_MANIFEST_BYTES)) return results;
  const mpdBlock = extractXmlTagBlocks(manifestText, "MPD")[0] ?? manifestText;
  const topBaseText = extractDirectChildText(mpdBlock, "BaseURL");
  const mpdBaseUrl = topBaseText
    ? (resolveHttpUrl(topBaseText, manifestUrl) ?? manifestUrl)
    : manifestUrl;
  const periodBlock = extractXmlTagBlocks(mpdBlock, "Period")[0] ?? mpdBlock;
  const periodBaseText = extractDirectChildText(periodBlock, "BaseURL");
  const periodBaseUrl = periodBaseText
    ? (resolveHttpUrl(periodBaseText, mpdBaseUrl) ?? mpdBaseUrl)
    : mpdBaseUrl;
  const sets = extractXmlTagBlocks(periodBlock, "AdaptationSet");
  for (const setBlock of sets) {
    const open = openingTag(setBlock);
    const contentType = (getXmlAttr(open, "contentType") ?? "").toLowerCase();
    const setMime = (getXmlAttr(open, "mimeType") ?? "").toLowerCase();
    const isTextSet =
      contentType === "text" ||
      setMime === "text/vtt" ||
      setMime === "application/ttml+xml" ||
      setMime === "application/x-subrip";
    if (!isTextSet) continue;
    const lang = (getXmlAttr(open, "lang") ?? "").slice(0, 32);
    const label = (getXmlAttr(open, "label") || lang || "Subtitles").slice(
      0,
      80,
    );
    const setBase = extractDirectChildText(setBlock, "BaseURL");
    const effectiveSetBase = setBase
      ? (resolveHttpUrl(setBase, periodBaseUrl) ?? periodBaseUrl)
      : periodBaseUrl;
    const reps = extractXmlTagBlocks(setBlock, "Representation");
    const targets = reps.length > 0 ? reps : [setBlock];
    for (const rep of targets) {
      const repBase = extractDirectChildText(rep, "BaseURL");
      const candidateUrl = repBase
        ? resolveHttpUrl(repBase, effectiveSetBase)
        : setBase
          ? effectiveSetBase
          : null;
      if (
        !candidateUrl ||
        candidateUrl === manifestUrl ||
        seen.has(candidateUrl)
      ) {
        continue;
      }
      const repMime = (
        getXmlAttr(openingTag(rep), "mimeType") ?? setMime
      ).toLowerCase();
      seen.add(candidateUrl);
      results.push({
        url: candidateUrl,
        manifestUrl,
        label,
        language: lang,
        isDefault: /value\s*=\s*["']main["']/i.test(setBlock),
        format:
          repMime === "text/vtt" || /\.vtt(?:[?#]|$)/i.test(candidateUrl)
            ? "vtt"
            : repMime === "application/ttml+xml" ||
                /\.(?:ttml|dfxp)(?:[?#]|$)/i.test(candidateUrl)
              ? "ttml"
              : "xml",
      });
    }
  }
  return results;
}

const MAX_MATCHED_MANIFESTS = 8;

export type ManifestMatch =
  | {
      readonly kind: "match";
      readonly id: string;
      readonly manifestUrl?: string;
      readonly subtitles?: readonly ManifestSubtitleRendition[];
    }
  /** A stream of this page is encrypted, and no other one fits. */
  | {
      readonly kind: "unsupported";
      readonly reason: "drm";
      /**
       * Only a player that holds keys can play what is encrypted here, and an
       * open broadcast is there as well.
       */
      readonly besideOpenBroadcast?: true;
    }
  | { readonly kind: "none" };

function manifestObservedInUrls(
  media: VodPlan,
  children: ReadonlySet<string | null>,
  observed: ReadonlyMap<string, number>,
): boolean {
  if (observed.size === 0) return false;
  for (const child of children) {
    if (child && observed.has(child)) return true;
  }
  if (media.kind === "file") {
    return observed.has(media.url);
  }
  if (media.plan.initSegmentUrl && observed.has(media.plan.initSegmentUrl)) {
    return true;
  }
  for (const seg of media.plan.segments) {
    if (observed.has(seg.url)) return true;
  }
  return false;
}

/**
 * Finds the only detected stream whose length and playback evidence match the
 * player. Candidates are scoped to the player's own document/frame; multiple
 * equal-duration streams are only resolved when observed playback requests
 * uniquely identify which stream the player is actually fetching.
 */
export async function matchManifestToDuration(
  manifests: readonly {
    readonly id: string;
    readonly url: string;
    readonly kind: AudioResourceKind;
  }[],
  /** Null for a broadcast, which is only checked for encryption. */
  playerDurationMs: number | null,
  options: VodLoadOptions,
): Promise<ManifestMatch> {
  const observed = observedPositions(options.selection ?? {});
  const loaded = await Promise.all(
    manifests.slice(-MAX_MATCHED_MANIFESTS).map(async (manifest) => {
      try {
        const { media, masterText, baseUrl } = await loadVodPlan(
          manifest.url,
          manifest.kind,
          options,
        );
        const durationMs =
          media.kind === "file" ? media.durationMs : media.plan.totalDurationMs;
        if (
          playerDurationMs === null ||
          !isAudioDurationCompatible({
            mediaDurationMs: durationMs,
            playerDurationMs,
            format: manifest.kind === "hls-manifest" ? "m3u8" : "mpd",
          }).compatible
        ) {
          return null;
        }
        const children = new Set(
          (masterText ?? "")
            .split(/\r?\n/)
            .flatMap((line) =>
              line.startsWith("#")
                ? [parseHlsAttributes(line).URI ?? ""]
                : [line],
            )
            .filter((uri) => uri.trim())
            .map((uri) => resolveHttpUrl(uri, baseUrl)),
        );
        const subtitles =
          manifest.kind === "hls-manifest" || manifest.kind === "dash-manifest"
            ? extractManifestSubtitleRenditions(
                masterText ?? "",
                baseUrl,
                manifest.kind,
              ).map((rendition) => ({
                ...rendition,
                // Its address may have been redirected; it is known by this one.
                manifestUrl: manifest.url,
              }))
            : [];
        const observedHit = manifestObservedInUrls(media, children, observed);
        return { manifest, children, subtitles, observedHit };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        return reason === "audioUnsupportedDrm" ||
          reason === "audioUnsupportedLive" ||
          reason === "audioTrackChoiceNeeded"
          ? {
              manifest,
              reason,
              needsKeySystem:
                error instanceof Error && error.cause === NEEDS_KEY_SYSTEM,
            }
          : null;
      }
    }),
  );
  const matches = loaded.flatMap((entry) => (entry?.children ? [entry] : []));
  const roots = matches.filter(
    ({ manifest }) =>
      !matches.some(({ children }) => children.has(manifest.url)),
  );
  if (roots.length > 0) {
    if (roots.length === 1 && roots[0]) {
      return {
        kind: "match",
        id: roots[0].manifest.id,
        ...(roots[0].subtitles.length > 0
          ? {
              manifestUrl: roots[0].manifest.url,
              subtitles: roots[0].subtitles,
            }
          : {}),
      };
    }
    // Multiple streams fit the duration: prefer the single one whose segments
    // or media playlists were actually fetched by this player's document.
    const observedRoots = roots.filter((entry) => entry.observedHit);
    if (observedRoots.length === 1 && observedRoots[0]) {
      return {
        kind: "match",
        id: observedRoots[0].manifest.id,
        ...(observedRoots[0].subtitles.length > 0
          ? {
              manifestUrl: observedRoots[0].manifest.url,
              subtitles: observedRoots[0].subtitles,
            }
          : {}),
      };
    }
    return { kind: "none" };
  }
  const withReason = (key: string) =>
    loaded.flatMap((entry) =>
      entry && "reason" in entry && entry.reason === key ? [entry] : [],
    );
  const encrypted = withReason("audioUnsupportedDrm");
  if (encrypted.length > 0) {
    return {
      kind: "unsupported",
      reason: "drm",
      ...(encrypted.every(({ needsKeySystem }) => needsKeySystem) &&
      withReason("audioUnsupportedLive").length > 0
        ? { besideOpenBroadcast: true }
        : {}),
    };
  }
  // The job on it ends by asking for the language, which is what is missing.
  const [undecided, ...others] = withReason("audioTrackChoiceNeeded");
  if (undecided) {
    return others.length === 0
      ? { kind: "match", id: undecided.manifest.id }
      : { kind: "none" };
  }
  return { kind: "none" };
}

/**
 * Identifies a stream by its layout and by bytes sampled across it. The URLs
 * alone cannot: their queries may carry either a signature or the video id.
 */
async function fingerprintVodPlan(
  plan: VodSegmentPlan,
  identity: readonly (string | undefined)[],
  options: VodLoadOptions,
): Promise<string> {
  const last = plan.segments.length - 1;
  const picks = new Set(
    [0, 0.25, 0.5, 0.75, 1].map((fraction) => Math.round(last * fraction)),
  );
  const samples = await Promise.all(
    plan.segments
      .filter((_, index) => picks.has(index))
      .map(async ({ url, byteRange }) => {
        const start = byteRange?.start ?? 0;
        const end = start + FINGERPRINT_SAMPLE_BYTES - 1;
        try {
          const { bytes } = await fetchBoundedBytes(url, {
            ...options,
            maxBytes: MAX_AUDIO_INPUT_BYTES,
            byteRange: { start, end: Math.min(end, byteRange?.end ?? end) },
          });
          return bytes;
        } catch {
          // Unreadable here: the exact URL can only cause a miss, never a mix-up.
          return new TextEncoder().encode(url);
        }
      }),
  );
  const layout = plan.segments.map(({ url, durationMs, byteRange }) => [
    canonicalMediaPath(url),
    durationMs,
    byteRange?.start,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await new Blob([
      JSON.stringify([
        ...identity,
        layout,
        samples.map((sample) => sample.byteLength),
      ]),
      ...(samples as Uint8Array<ArrayBuffer>[]),
    ]).arrayBuffer(),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Opens an authorized on-demand HLS (`.m3u8`) or DASH (`.mpd`) stream as a
 * bounded `WindowedAudioSource`.
 */
export async function loadSegmentedVodWindowedSource(
  manifestUrl: string,
  kind: "hls-manifest" | "dash-manifest",
  meta: {
    readonly id: string;
    readonly name: string;
    readonly format: AudioContainerFormat;
    readonly pageOrigin?: string;
    readonly timelineOffsetMs?: number;
  },
  options: VodLoadOptions & {
    readonly decodeSegment?: typeof decodeMediaSegment;
    readonly expectedPlayerDurationMs?: number | null;
  },
): Promise<{ source: WindowedAudioSource; fingerprint: string | null }> {
  const { media } = await loadVodPlan(manifestUrl, kind, options);
  if (media.kind === "file") {
    return openRecordedMediaSource(
      media.url,
      {
        ...meta,
        kind,
        sourceType: "detected-resource",
        timelineOffsetMs: meta.timelineOffsetMs ?? 0,
      },
      {
        ...options,
        ...(options.selection?.language
          ? { sourceLanguage: options.selection.language }
          : {}),
      },
    );
  }
  const { plan } = media;
  if (
    options.expectedPlayerDurationMs !== undefined &&
    options.expectedPlayerDurationMs !== null &&
    Number.isFinite(options.expectedPlayerDurationMs) &&
    options.expectedPlayerDurationMs > 0
  ) {
    const durationCheck = isAudioDurationCompatible({
      mediaDurationMs: plan.totalDurationMs,
      playerDurationMs: options.expectedPlayerDurationMs,
      timelineOffsetMs: meta.timelineOffsetMs ?? 0,
      format: kind === "hls-manifest" ? "m3u8" : "mpd",
    });
    if (!durationCheck.compatible) {
      throw new Error("audioDurationMismatch");
    }
  }
  return {
    source: createSegmentedVodWindowedSource(
      plan,
      { ...meta, kind },
      {
        ...options,
        ...(options.selection?.language
          ? { sourceLanguage: options.selection.language }
          : {}),
      },
    ),
    fingerprint: await fingerprintVodPlan(
      plan,
      [meta.pageOrigin, kind],
      options,
    ),
  };
}
