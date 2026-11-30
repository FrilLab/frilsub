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
      return typeof message.id === "string" && message.id.length <= 128;
    default:
      return false;
  }
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}
