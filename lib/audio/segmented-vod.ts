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
import { decodeMediaSegment } from "./demuxed-source";
import { canonicalMediaPath } from "./detector";
import {
  DEFAULT_WINDOW_DURATION_MS,
  type DecodedAudioWindow,
  keepProbedWindows,
  layoutStartMs,
  MAX_WINDOWED_DURATION_MS,
  readSpokenProbeSamples,
  type WindowDescriptor,
  type WindowedAudioSource,
  windowEndMs,
} from "./windowed-decoder";

export const VOD_SEGMENT_TIMEOUT_MS = 20_000;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_SEGMENTS = 6_000;
const FINGERPRINT_SAMPLE_BYTES = 64 * 1024;

export interface VodSegmentItem {
  readonly index: number;
  readonly url: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly byteRange?: { readonly start: number; readonly end: number };
}

export interface VodSegmentPlan {
  readonly format: "hls" | "dash";
  readonly manifestUrl: string;
  readonly initSegmentUrl?: string;
  readonly initByteRange?: { readonly start: number; readonly end: number };
  readonly segments: readonly VodSegmentItem[];
  readonly totalDurationMs: number;
  readonly mimeType?: string;
}

export type ManifestParseResult =
  | { readonly ok: true; readonly kind: "media"; readonly plan: VodSegmentPlan }
  | { readonly ok: true; readonly kind: "master"; readonly variantUrl: string }
  | {
      readonly ok: false;
      readonly errorKey:
        | "audioUnsupportedDrm"
        | "audioUnsupportedLive"
        | "audioUnsupportedStream"
        | "audioTooLong";
      readonly reason: string;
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

/**
 * Parses a standards-based HLS playlist (Master or Media).
 * Strictly rejects encrypted playlists (`#EXT-X-KEY` != `NONE`) and live
 * playlists (missing `#EXT-X-ENDLIST`) without attempting any bypass.
 */
export function parseHlsManifest(
  text: string,
  manifestUrl: string,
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
  for (const line of lines) {
    if (
      line.startsWith("#EXT-X-KEY:") ||
      line.startsWith("#EXT-X-SESSION-KEY:")
    ) {
      const attrs = parseHlsAttributes(line);
      const method = (attrs.METHOD ?? "").toUpperCase();
      if (method && method !== "NONE") {
        return {
          ok: false,
          errorKey: "audioUnsupportedDrm",
          reason: `Encrypted HLS stream (${method}) is unsupported.`,
        };
      }
    }
  }

  // Master playlist: select best audio rendition or lowest-bandwidth stream variant.
  const isMaster = lines.some((l) => l.startsWith("#EXT-X-STREAM-INF:"));
  if (isMaster) {
    let preferredAudioUri: string | null = null;
    for (const line of lines) {
      if (!line.startsWith("#EXT-X-MEDIA:")) continue;
      const attrs = parseHlsAttributes(line);
      if ((attrs.TYPE ?? "").toUpperCase() !== "AUDIO" || !attrs.URI) continue;
      const resolved = resolveHttpUrl(attrs.URI, manifestUrl);
      if (!resolved) continue;
      if (!preferredAudioUri || attrs.DEFAULT === "YES") {
        preferredAudioUri = resolved;
      }
    }
    if (preferredAudioUri) {
      return { ok: true, kind: "master", variantUrl: preferredAudioUri };
    }

    let bestVariantUrl: string | null = null;
    let bestBandwidth = Number.POSITIVE_INFINITY;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
      const attrs = parseHlsAttributes(line);
      const bw = Number(attrs.BANDWIDTH ?? "0") || Number.POSITIVE_INFINITY;
      const uriLine = lines[i + 1];
      if (!uriLine || uriLine.startsWith("#")) continue;
      const resolved = resolveHttpUrl(uriLine, manifestUrl);
      if (resolved && bw < bestBandwidth) {
        bestBandwidth = bw;
        bestVariantUrl = resolved;
      }
    }
    if (!bestVariantUrl) {
      return {
        ok: false,
        errorKey: "audioUnsupportedStream",
        reason: "HLS master playlist has no accessible media variant.",
      };
    }
    return { ok: true, kind: "master", variantUrl: bestVariantUrl };
  }

  // Media playlist MUST be on-demand (`#EXT-X-ENDLIST` present).
  const hasEndList = lines.some((l) => l === "#EXT-X-ENDLIST");
  if (!hasEndList) {
    return {
      ok: false,
      errorKey: "audioUnsupportedLive",
      reason: "Live HLS stream without #EXT-X-ENDLIST is unsupported.",
    };
  }

  let initSegmentUrl: string | undefined;
  let initByteRange: { start: number; end: number } | undefined;
  let pendingDurationMs = 0;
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
          initSegmentUrl = resolved;
          if (attrs.BYTERANGE) {
            initByteRange = parseHlsByteRange(attrs.BYTERANGE, 0);
          }
        }
      }
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      const durStr = line.slice(8).split(",", 1)[0]?.trim() ?? "";
      const sec = Number.parseFloat(durStr);
      pendingDurationMs =
        Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0;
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

    const startMs = cursorMs;
    const endMs = cursorMs + pendingDurationMs;
    segments.push({
      index: segments.length,
      url: segUrl,
      startMs,
      endMs,
      durationMs: pendingDurationMs,
      ...(pendingByteRange ? { byteRange: pendingByteRange } : {}),
    });
    cursorMs = endMs;
    pendingDurationMs = 0;
    pendingByteRange = undefined;
    if (segments.length >= MAX_SEGMENTS) break;
  }

  if (segments.length === 0 || cursorMs <= 0) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "HLS playlist contained no decodable segments.",
    };
  }
  if (cursorMs > MAX_WINDOWED_DURATION_MS) {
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
      ...(initSegmentUrl ? { initSegmentUrl } : {}),
      ...(initByteRange ? { initByteRange } : {}),
      segments,
      totalDurationMs: cursorMs,
    },
  };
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

function getXmlAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i");
  const m = re.exec(tag);
  return m?.[1];
}

function extractXmlTagBlocks(xml: string, tagName: string): string[] {
  const re = new RegExp(
    `<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}>|<${tagName}\\b[^>]*\\/>`,
    "gi",
  );
  return xml.match(re) ?? [];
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
          ? rest.slice(0, closingMatch.index).trim()
          : undefined;
      }
      if (!isSelfClosing) depth += 1;
    }
    match = token.exec(body);
  }
  return undefined;
}

function applyDashTemplate(
  template: string,
  vars: { repId: string; number?: number; time?: number },
): string {
  return template
    .replace(/\$RepresentationID\$/g, vars.repId)
    .replace(/\$Number(?:%0(\d+)d)?\$/g, (_m, width) => {
      const n = String(vars.number ?? 0);
      return width ? n.padStart(Number(width), "0") : n;
    })
    .replace(/\$Time(?:%0(\d+)d)?\$/g, (_m, width) => {
      const t = String(vars.time ?? 0);
      return width ? t.padStart(Number(width), "0") : t;
    })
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
): ManifestParseResult {
  if (!/<MPD\b/i.test(xmlText)) {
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
  const periodBlock = periodBlocks[0] ?? "";
  const periodOpen = /<Period\b[^>]*>/i.exec(periodBlock)?.[0] ?? "";
  const periodStartMs = parseIso8601DurationMs(getXmlAttr(periodOpen, "start"));
  const nextPeriodOpen = /<Period\b[^>]*>/i.exec(periodBlocks[1] ?? "")?.[0];
  const nextPeriodStartMs = parseIso8601DurationMs(
    getXmlAttr(nextPeriodOpen ?? "", "start"),
  );
  const declaredPeriodDurationMs = parseIso8601DurationMs(
    getXmlAttr(periodOpen, "duration"),
  );
  const inferredPeriodDurationMs =
    nextPeriodStartMs > periodStartMs
      ? nextPeriodStartMs - periodStartMs
      : periodBlocks.length === 1 && mpdDurationMs > periodStartMs
        ? mpdDurationMs - periodStartMs
        : 0;
  const periodDurationMs = declaredPeriodDurationMs || inferredPeriodDurationMs;
  const periodBaseText = periodBlock
    ? extractDirectChildText(periodBlock, "BaseURL")
    : undefined;
  const periodBaseUrl = periodBaseText
    ? (resolveHttpUrl(periodBaseText, mpdBaseUrl) ?? mpdBaseUrl)
    : mpdBaseUrl;
  const setContainer = periodBlock || mpdBlock;
  const adaptationSets = extractXmlTagBlocks(setContainer, "AdaptationSet");
  const audioSet = adaptationSets.find((block) => {
    const open = /<AdaptationSet\b[^>]*>/i.exec(block)?.[0] ?? "";
    const mime = (getXmlAttr(open, "mimeType") ?? "").toLowerCase();
    const contentType = (getXmlAttr(open, "contentType") ?? "").toLowerCase();
    return (
      contentType === "audio" ||
      mime.startsWith("audio/") ||
      /mimeType\s*=\s*"audio\//i.test(block)
    );
  });

  if (!audioSet) {
    return {
      ok: false,
      errorKey: "audioUnsupportedStream",
      reason: "DASH manifest has no accessible audio AdaptationSet.",
    };
  }

  const setOpen = /<AdaptationSet\b[^>]*>/i.exec(audioSet)?.[0] ?? "";
  const setMime = getXmlAttr(setOpen, "mimeType") ?? "";
  const setBaseText = extractDirectChildText(audioSet, "BaseURL");
  const setBaseUrl = setBaseText
    ? (resolveHttpUrl(setBaseText, periodBaseUrl) ?? periodBaseUrl)
    : periodBaseUrl;
  const reps = extractXmlTagBlocks(audioSet, "Representation");
  // Choose lowest-bandwidth representation for fast, low-memory audio extraction.
  let chosenRep = reps[0] ?? "";
  let chosenBw = Number.POSITIVE_INFINITY;
  for (const rep of reps) {
    const open = /<Representation\b[^>]*>/i.exec(rep)?.[0] ?? "";
    const bw =
      Number(getXmlAttr(open, "bandwidth") ?? "0") || Number.POSITIVE_INFINITY;
    if (bw < chosenBw) {
      chosenBw = bw;
      chosenRep = rep;
    }
  }
  const repOpen = /<Representation\b[^>]*>/i.exec(chosenRep)?.[0] ?? "";
  const repId = getXmlAttr(repOpen, "id") ?? "audio";
  const repMime = getXmlAttr(repOpen, "mimeType") ?? setMime;
  const repBaseText = extractDirectChildText(chosenRep, "BaseURL");
  const effectiveBase = repBaseText
    ? (resolveHttpUrl(repBaseText, setBaseUrl) ?? setBaseUrl)
    : setBaseUrl;

  const segTemplateBlock =
    extractXmlTagBlocks(chosenRep, "SegmentTemplate")[0] ??
    extractXmlTagBlocks(audioSet, "SegmentTemplate")[0];
  const segListBlock =
    extractXmlTagBlocks(chosenRep, "SegmentList")[0] ??
    extractXmlTagBlocks(audioSet, "SegmentList")[0];

  const segments: VodSegmentItem[] = [];
  let initSegmentUrl: string | undefined;
  let totalDurationMs = 0;

  if (segTemplateBlock) {
    const tmplOpen =
      /<SegmentTemplate\b[^>]*>/i.exec(segTemplateBlock)?.[0] ?? "";
    const timescale = Math.max(
      1,
      Number(getXmlAttr(tmplOpen, "timescale") ?? "1"),
    );
    const startNumber = Math.max(
      0,
      Number(getXmlAttr(tmplOpen, "startNumber") ?? "1"),
    );
    const initTmpl = getXmlAttr(tmplOpen, "initialization");
    const mediaTmpl = getXmlAttr(tmplOpen, "media");
    if (initTmpl) {
      const resolvedInit = resolveHttpUrl(
        applyDashTemplate(initTmpl, { repId }),
        effectiveBase,
      );
      if (resolvedInit) initSegmentUrl = resolvedInit;
    }

    if (mediaTmpl) {
      const timelineBlock = extractXmlTagBlocks(
        segTemplateBlock,
        "SegmentTimeline",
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
                ? Math.round((periodDurationMs * timescale) / 1000)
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
            const startMs = Math.round((curTicks / timescale) * 1000);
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
                number: segNum,
                time: curTicks,
              }),
              effectiveBase,
            );
            if (segUrl) {
              segments.push({
                index: segments.length,
                url: segUrl,
                startMs,
                endMs: startMs + durMs,
                durationMs: durMs,
              });
            }
            curTicks += dTicks;
            segNum += 1;
            totalDurationMs = Math.max(totalDurationMs, startMs + durMs);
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
        const durationTicks = Number(getXmlAttr(tmplOpen, "duration") ?? "0");
        if (durationTicks > 0 && mpdDurationMs > 0) {
          const segDurMs = Math.round((durationTicks / timescale) * 1000);
          const count = Math.min(
            MAX_SEGMENTS,
            Math.ceil(mpdDurationMs / Math.max(1, segDurMs)),
          );
          for (let i = 0; i < count; i += 1) {
            const startMs = i * segDurMs;
            const endMs = Math.min(mpdDurationMs, startMs + segDurMs);
            const segUrl = resolveHttpUrl(
              applyDashTemplate(mediaTmpl, {
                repId,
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
          totalDurationMs = mpdDurationMs;
        }
      }
    }
  } else if (segListBlock) {
    const listOpen = /<SegmentList\b[^>]*>/i.exec(segListBlock)?.[0] ?? "";
    const timescale = Math.max(
      1,
      Number(getXmlAttr(listOpen, "timescale") ?? "1"),
    );
    const durationTicks = Number(getXmlAttr(listOpen, "duration") ?? "0");
    const segDurMs =
      durationTicks > 0
        ? Math.round((durationTicks / timescale) * 1000)
        : 4_000;
    const initNode = extractXmlTagBlocks(segListBlock, "Initialization")[0];
    const initSrc = initNode ? getXmlAttr(initNode, "sourceURL") : undefined;
    if (initSrc) {
      initSegmentUrl = resolveHttpUrl(initSrc, effectiveBase) ?? undefined;
    }
    const segUrls = extractXmlTagBlocks(segListBlock, "SegmentURL");
    let cursorMs = 0;
    for (const node of segUrls.slice(0, MAX_SEGMENTS)) {
      const media = getXmlAttr(node, "media");
      if (!media) continue;
      const segUrl = resolveHttpUrl(media, effectiveBase);
      if (!segUrl) continue;
      const endMs = cursorMs + segDurMs;
      segments.push({
        index: segments.length,
        url: segUrl,
        startMs: cursorMs,
        endMs,
        durationMs: segDurMs,
      });
      cursorMs = endMs;
    }
    totalDurationMs = mpdDurationMs || cursorMs;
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
      segments,
      totalDurationMs,
      ...(repMime ? { mimeType: repMime } : {}),
    },
  };
}

async function fetchBoundedBytes(
  url: string,
  options: {
    readonly signal?: AbortSignal;
    readonly maxBytes: number;
    readonly byteRange?: { readonly start: number; readonly end: number };
    readonly fetchImpl?: typeof fetch;
    readonly authorizeUrl: (url: string) => Promise<boolean>;
  },
): Promise<Uint8Array> {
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
      return slice(new Uint8Array(ab));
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
    return slice(out);
  } catch (error) {
    if (options.signal?.aborted) throw new Error("audioCancelled");
    if (timedOut) throw new Error("timeout");
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

interface SegmentedWindowGroup {
  readonly descriptor: WindowDescriptor;
  readonly segments: readonly VodSegmentItem[];
}

function groupSegmentsIntoWindows(
  segments: readonly VodSegmentItem[],
  windowDurationMs: number,
  playheadMs: number | undefined,
): SegmentedWindowGroup[] {
  const groups: SegmentedWindowGroup[] = [];
  let bucket: VodSegmentItem[] = [];
  const totalMs = segments.at(-1)?.endMs ?? 0;
  const layoutMs = layoutStartMs(playheadMs, totalMs);
  // Windows hold whole segments, so begin with the one being watched.
  const firstMs =
    layoutMs === undefined
      ? undefined
      : segments.find((segment) => segment.endMs > layoutMs)?.startMs;

  const flush = () => {
    if (bucket.length === 0) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    if (!first || !last) return;
    const dur = Math.max(1, last.endMs - first.startMs);
    groups.push({
      descriptor: {
        index: groups.length,
        sourceStartMs: first.startMs,
        sourceEndMs: last.endMs,
        coreDurationMs: dur,
        durationMs: dur,
      },
      segments: bucket,
    });
    bucket = [];
  };

  for (const seg of segments) {
    bucket.push(seg);
    const startMs = bucket[0]?.startMs ?? seg.startMs;
    if (seg.endMs >= windowEndMs(startMs, firstMs, totalMs, windowDurationMs)) {
      flush();
    }
  }
  flush();
  return groups;
}

/**
 * Wraps a validated, unencrypted on-demand HLS or DASH segment plan as a
 * bounded `WindowedAudioSource`. Only fetches the segments required for each
 * active ~25s window, decodes that single window to 16 kHz mono PCM, and
 * immediately releases raw segment and decoded sample buffers.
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
    readonly windowDurationMs?: number;
    /** Media time the user is watching. */
    readonly playheadMs?: number;
    readonly targetSampleRate?: number;
    readonly silenceThresholdRms?: number;
    readonly decodeSegment?: typeof decodeMediaSegment;
    readonly fetchImpl?: typeof fetch;
    readonly signal?: AbortSignal;
    readonly authorizeUrl: (url: string) => Promise<boolean>;
  },
): WindowedAudioSource {
  const targetRate = options.targetSampleRate ?? DEFAULT_TARGET_SAMPLE_RATE;
  const silenceThresholdRms =
    options.silenceThresholdRms ?? DEFAULT_CHUNKING_OPTIONS.silenceThresholdRms;
  const groups = groupSegmentsIntoWindows(
    plan.segments,
    options.windowDurationMs ?? DEFAULT_WINDOW_DURATION_MS,
    options.playheadMs,
  );
  const windows = groups.map((g) => g.descriptor);

  let initBytes: Uint8Array | null = null;
  let released = false;

  const ensureInitBytes = async (): Promise<Uint8Array | null> => {
    if (!plan.initSegmentUrl) return null;
    if (initBytes) return initBytes;
    const fetched = await fetchBoundedBytes(plan.initSegmentUrl, {
      maxBytes: Math.min(4 * 1024 * 1024, MAX_AUDIO_INPUT_BYTES),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(plan.initByteRange ? { byteRange: plan.initByteRange } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      authorizeUrl: options.authorizeUrl,
    });
    initBytes = fetched;
    return initBytes;
  };

  const decodeSingleWindow = async (
    group: SegmentedWindowGroup,
  ): Promise<Float32Array> => {
    if (released) return new Float32Array(0);
    const init = await ensureInitBytes();
    const decodeSegment = options.decodeSegment ?? decodeMediaSegment;
    const { sourceStartMs, durationMs } = group.descriptor;
    const joined = new Float32Array(
      Math.round((durationMs / 1000) * targetRate),
    );
    let windowBytes = 0;
    for (const seg of group.segments) {
      const bytes = await fetchBoundedBytes(seg.url, {
        maxBytes: MAX_AUDIO_INPUT_BYTES - windowBytes,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(seg.byteRange ? { byteRange: seg.byteRange } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        authorizeUrl: options.authorizeUrl,
      });
      windowBytes += bytes.byteLength;
      const media = new Uint8Array((init?.byteLength ?? 0) + bytes.byteLength);
      if (init) media.set(init, 0);
      media.set(bytes, init?.byteLength ?? 0);
      const pcm = await decodeSegment(
        media,
        seg.durationMs,
        targetRate,
        options.signal,
      );
      // Place by playlist time so one short segment cannot shift later cues.
      const at = Math.round(
        ((seg.startMs - sourceStartMs) / 1000) * targetRate,
      );
      joined.set(pcm.subarray(0, Math.max(0, joined.length - at)), at);
      pcm.fill(0);
      media.fill(0);
      bytes.fill(0);
    }
    return joined;
  };

  const decode = async (index: number): Promise<DecodedAudioWindow> => {
    const group = groups[index];
    if (!group)
      throw new RangeError(`VOD window index out of bounds: ${index}`);
    const samples = await decodeSingleWindow(group);
    const rms = computeRms(samples);
    return {
      ...group.descriptor,
      samples,
      sampleRate: targetRate,
      rms,
      isSilence: rms < silenceThresholdRms,
      ownsSamples: true,
    };
  };
  const probed = keepProbedWindows(decode);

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
    decodeWindow: probed.decode,
    async readProbeSamples(
      maxSeconds = 30,
      startMs = 0,
    ): Promise<Float32Array> {
      return readSpokenProbeSamples(
        windows,
        decode,
        probed.keep,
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
      probed.clear();
      released = true;
      if (initBytes) {
        try {
          initBytes.fill(0);
        } catch {
          // Ignore.
        }
        initBytes = null;
      }
    },
  };
}

interface VodLoadOptions {
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly authorizeUrl: (url: string) => Promise<boolean>;
}

/** Loads one manifest, following at most one HLS master -> media playlist hop. */
async function loadVodPlan(
  manifestUrl: string,
  kind: AudioResourceKind,
  options: VodLoadOptions,
): Promise<{ plan: VodSegmentPlan; masterText: string | null }> {
  const fetchText = async (url: string) =>
    new TextDecoder().decode(
      await fetchBoundedBytes(url, {
        ...options,
        maxBytes: MAX_MANIFEST_BYTES,
      }),
    );
  const text = await fetchText(manifestUrl);
  let parsed =
    kind === "hls-manifest"
      ? parseHlsManifest(text, manifestUrl)
      : parseDashManifest(text, manifestUrl);
  let masterText: string | null = null;
  if (parsed.ok && parsed.kind === "master") {
    masterText = text;
    parsed = parseHlsManifest(
      await fetchText(parsed.variantUrl),
      parsed.variantUrl,
    );
  }
  if (!parsed.ok) throw new Error(parsed.errorKey);
  if (parsed.kind !== "media") throw new Error("audioUnsupportedStream");
  return { plan: parsed.plan, masterText };
}

const MAX_MATCHED_MANIFESTS = 8;

/**
 * Returns the id of the only detected stream whose length matches the player,
 * or null when none or several unrelated streams match. A media playlist listed
 * in a matching master playlist is the same stream, not a second candidate.
 */
export async function matchManifestToDuration(
  manifests: readonly {
    readonly id: string;
    readonly url: string;
    readonly kind: AudioResourceKind;
  }[],
  playerDurationMs: number,
  options: VodLoadOptions,
): Promise<string | null> {
  const toleranceMs = 1_500 + playerDurationMs * 0.005;
  const loaded = await Promise.all(
    manifests.slice(-MAX_MATCHED_MANIFESTS).map(async (manifest) => {
      try {
        const { plan, masterText } = await loadVodPlan(
          manifest.url,
          manifest.kind,
          options,
        );
        if (Math.abs(plan.totalDurationMs - playerDurationMs) > toleranceMs) {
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
            .map((uri) => resolveHttpUrl(uri, manifest.url)),
        );
        return { manifest, children };
      } catch {
        return null;
      }
    }),
  );
  const matches = loaded.filter((entry) => entry !== null);
  const roots = matches.filter(
    ({ manifest }) =>
      !matches.some(({ children }) => children.has(manifest.url)),
  );
  return roots.length === 1 ? (roots[0]?.manifest.id ?? null) : null;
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
          return await fetchBoundedBytes(url, {
            ...options,
            maxBytes: MAX_AUDIO_INPUT_BYTES,
            byteRange: { start, end: Math.min(end, byteRange?.end ?? end) },
          });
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
    readonly playheadMs?: number;
  },
): Promise<{ source: WindowedAudioSource; fingerprint: string }> {
  const { plan } = await loadVodPlan(manifestUrl, kind, options);
  return {
    source: createSegmentedVodWindowedSource(plan, { ...meta, kind }, options),
    fingerprint: await fingerprintVodPlan(
      plan,
      [meta.pageOrigin, kind],
      options,
    ),
  };
}
