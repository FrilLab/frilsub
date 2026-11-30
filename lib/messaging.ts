import type { ExtensionMessage } from "../types/subtitle";

export function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.tabId) || (message.tabId as number) < 0)
    return false;
  switch (message.type) {
    case "GET_SUBTITLES":
    case "GET_PERMISSION":
      return true;
    case "GET_CONTENT":
      return typeof message.id === "string" && message.id.length <= 128;
    default:
      return false;
  }
}
