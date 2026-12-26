import type { SubtitleExportFormat, SubtitleTrack } from "../../types/subtitle";
import { withoutEmptyCues } from "./export-coverage";
import { withKnownEnds } from "./open-cues";
import { serializeSubtitleTrack, subtitleExportFilename } from "./serializer";

export interface ExportFile {
  readonly content: string;
  readonly mimeType: string;
  readonly filename: string;
}

/** The file for what is shown, or null when it has no usable times. */
export function buildExportFile(params: {
  readonly original: SubtitleTrack;
  /** Set when the translation is exported. */
  readonly translated?: SubtitleTrack | null;
  readonly format: SubtitleExportFormat;
  readonly sourceName: string;
  readonly targetLanguage: string;
  readonly generated: boolean;
  readonly edited: boolean;
  readonly partial: boolean;
}): ExportFile | null {
  const { original, translated, format, generated } = params;
  const result = serializeSubtitleTrack(
    withKnownEnds(withoutEmptyCues(translated ?? original)),
    format,
  );
  if (!result.ok) return null;
  const kind = translated
    ? (translated.language ?? params.targetLanguage)
    : params.edited
      ? "edited"
      : generated
        ? ""
        : "original";
  return {
    content: result.content,
    mimeType: result.mimeType,
    filename: subtitleExportFilename(
      params.sourceName,
      format,
      [generated ? "generated" : "", kind, params.partial ? "partial" : ""]
        .filter(Boolean)
        .join("-"),
    ),
  };
}
