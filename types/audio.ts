export type AudioResourceKind =
  | "standalone"
  | "muxed"
  | "hls-manifest"
  | "dash-manifest"
  /** A file the page holds itself, behind the player's own `blob:` address. */
  | "page-blob"
  /** Sound of the selected tab, heard while a recorded video plays. */
  | "tab-audio"
  | "unsupported-stream";

export type AudioContainerFormat =
  | "mp3"
  | "wav"
  | "aac"
  | "m4a"
  | "ogg"
  | "opus"
  | "flac"
  | "webm"
  | "mp4"
  | "mov"
  | "mkv"
  | "m3u8"
  | "mpd"
  | "unknown";

export type AudioUnsupportedReason = "segmented_stream" | "unsupported_codec";

export interface AudioEntry {
  readonly id: string;
  readonly url: string;
  /** Non-reversible FNV-1a hash of the exact media URL for strict player matching (never exposes signed query params). */
  readonly urlHash?: string;
  /** Sanitized origin + pathname (without query/hash) for secondary unambiguous direct matching. */
  readonly canonicalPath?: string;
  readonly name: string;
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind;
  readonly contentType: string;
  readonly contentLength: number | null;
  readonly timelineOffsetMs: number;
  readonly detectedAt: number;
  readonly pageOrigin?: string;
  /** Frame whose document requested or holds it, when that is known. */
  readonly frameId?: number;
  /** Document/tab revision when this resource was observed. */
  readonly documentRevision?: number;
  /** Document ID from page discovery when known. */
  readonly documentId?: string;
  readonly unsupportedReason?: AudioUnsupportedReason;
}

export interface AudioResourceSummary {
  readonly id: string;
  readonly urlHash?: string;
  readonly canonicalPath?: string;
  readonly name: string;
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind;
  readonly contentType: string;
  readonly contentLength: number | null;
  readonly timelineOffsetMs: number;
  readonly detectedAt: number;
  readonly pageOrigin?: string;
  /** Frame whose document requested or holds it, when that is known. */
  readonly frameId?: number;
  readonly documentRevision?: number;
  readonly documentId?: string;
  readonly unsupportedReason?: AudioUnsupportedReason;
}

export interface AudioSpeechInterval {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly isSilence: boolean;
  readonly rms: number;
}

export interface ExtractedAudioSource {
  readonly id: string;
  readonly sourceType: "detected-resource" | "local-file";
  readonly name: string;
  readonly format: AudioContainerFormat;
  readonly kind: AudioResourceKind | "local-file";
  readonly pageOrigin?: string;
  readonly timelineOffsetMs: number;
  readonly durationMs: number;
  readonly sampleRate: number;
  readonly originalChannels: number;
  readonly byteLength: number;
  readonly samples: Float32Array;
  readonly intervals: readonly AudioSpeechInterval[];
  readonly speechIntervalCount: number;
  readonly silenceIntervalCount: number;
  readonly silenceRatio: number;
}

export type AudioExtractionStage =
  "fetching" | "decode" | "resample" | "segment";
