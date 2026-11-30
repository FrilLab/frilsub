import type { ExtensionMessage } from "../types/subtitle";

export function isExtensionMessage(value: unknown): value is ExtensionMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.tabId) || (message.tabId as number) < 0)
    return false;
  switch (message.type) {
    case "GET_STATE":
      return true;
    case "SET_ENABLED":
      return typeof message.enabled === "boolean";
    case "ENABLE_SITE":
      return (
        typeof message.origin === "string" && message.origin.length <= 2048
      );
    case "GET_CONTENT":
      return typeof message.id === "string" && message.id.length <= 128;
    default:
      return false;
  }
}
