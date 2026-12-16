import type { ExtensionMessage } from "../types/subtitle";

export function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.tabId) || (message.tabId as number) < 0)
    return false;
  switch (message.type) {
    case "GET_STATE":
      return true;
    case "STOP_DETECTION":
      return true;
    case "BEGIN_ACTIVATION":
      return (
        typeof message.origin === "string" &&
        message.origin.length <= 2048 &&
        validId(message.id)
      );
    case "FINISH_ACTIVATION":
    case "CANCEL_ACTIVATION":
      return validId(message.id);
    case "GET_CONTENT":
    case "AUTHORIZE_AUDIO_FETCH":
      return validId(message.id);
    case "SAVE_GENERATED_TRANSCRIPT":
      return (
        validRevision(message.revision) &&
        typeof message.filename === "string" &&
        message.filename.length > 0 &&
        message.filename.length <= 256 &&
        isTrackObject(message.track)
      );
    case "UPDATE_GENERATED_EDIT":
      return (
        validRevision(message.revision) &&
        validId(message.id) &&
        (message.editedTrack === null || isTrackObject(message.editedTrack))
      );
    case "REMOVE_GENERATED_TRANSCRIPT":
      return validRevision(message.revision) && validId(message.id);
    default:
      return false;
  }
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

function validRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTrackObject(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const track = value as Record<string, unknown>;
  return (
    typeof track.id === "string" &&
    track.id.length > 0 &&
    track.id.length <= 128 &&
    typeof track.plainText === "string" &&
    (track.timing === "timed" || track.timing === "untimed")
  );
}
