/**
 * Checks on received bytes, before anything decodes them.
 *
 * Adapted from FrilLens Plus, MIT License, Copyright (c) 2026 mors119:
 * https://github.com/FrilLab/frillens-plus at
 * ea5c27fabfaed2e0b15538921b244f19164abe92ebbde15aacc25675450b00df
 * (lib/video/inspection/container-validator.ts,
 * lib/video/security/protected-media-detector.ts and manifest-validation.ts).
 * The licence text is in THIRD_PARTY_NOTICES.txt.
 */

const PROTECTION_BOXES = new Set([
  "pssh",
  "sinf",
  "tenc",
  "senc",
  "encv",
  "enca",
]);
const CONTAINER_BOXES = new Set([
  "moov",
  "trak",
  "mdia",
  "minf",
  "stbl",
  "moof",
  "traf",
  "schi",
  "udta",
  "edts",
]);
const PROTECTION_SCAN_BYTES = 512 * 1024;
const MAX_SCANNED_BOXES = 2_048;

/** Finds the MP4 boxes that mark encrypted media. Absence proves nothing. */
export function hasMp4ProtectionBoxes(bytes: Uint8Array): boolean {
  if (bytes.length < 16) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const limit = Math.min(bytes.length, PROTECTION_SCAN_BYTES);
  let offset = 0;
  for (
    let boxes = 0;
    offset + 8 <= limit && boxes < MAX_SCANNED_BOXES;
    boxes += 1
  ) {
    const rawSize = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (PROTECTION_BOXES.has(type)) return true;
    const headerSize = rawSize === 1 ? 16 : 8;
    if (offset + headerSize > limit) break;
    const size =
      rawSize === 1
        ? Number(view.getBigUint64(offset + 8))
        : rawSize === 0
          ? limit - offset
          : rawSize;
    if (!Number.isSafeInteger(size) || size < headerSize) break;
    if (CONTAINER_BOXES.has(type)) offset += headerSize;
    // Version and flags, and for "stsd" a count, come before the child boxes.
    else if (type === "meta") offset += headerSize + 4;
    else if (type === "stsd") offset += headerSize + 8;
    else offset += size;
  }
  return false;
}

/**
 * Where an MP4 file goes on after the first boxes, if `head` ends before its
 * index: many files keep the index behind the media data.
 */
export function offsetOfLateMp4Index(head: Uint8Array): number | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let offset = 0;
  for (let boxes = 0; boxes < 64; boxes += 1) {
    if (offset + 16 > head.length) return offset > head.length ? offset : null;
    const rawSize = view.getUint32(offset);
    const type = String.fromCharCode(...head.subarray(offset + 4, offset + 8));
    if (boxes === 0 && type !== "ftyp") return null;
    if (type === "moov" || type === "moof") return null;
    const size =
      rawSize === 1 ? Number(view.getBigUint64(offset + 8)) : rawSize;
    if (!Number.isSafeInteger(size) || size < 8) return null;
    offset += size;
  }
  return null;
}

/** Web pages and JSON answers, which servers send in place of media. */
export function isKnownNonMediaText(bytes: Uint8Array): boolean {
  const sample = new TextDecoder()
    .decode(bytes.subarray(0, 512))
    .replace(/^\uFEFF/, "")
    .trimStart();
  return (
    /^<(?:!doctype\s+html|html|head|body|script|svg|title|meta)\b/i.test(
      sample,
    ) ||
    /^\{[\s\S]{0,200}"/.test(sample) ||
    /^\[[\s\S]{0,120}(?:\{|"|true|false|null|\d)/.test(sample) ||
    /^WEBVTT\b/.test(sample)
  );
}

/** A DASH manifest that is safe to parse: bounded and without XML entities. */
export function isSafeDashManifest(text: string, maxLength: number): boolean {
  return (
    text.length <= maxLength &&
    !/<!(?:DOCTYPE|ENTITY)\b/i.test(text) &&
    /<MPD\b/i.test(text)
  );
}
