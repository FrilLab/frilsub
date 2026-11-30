export interface CaptureScope {
  tabId: number;
  origin: string;
}

export function webOrigin(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function originPattern(value?: string): string | null {
  const origin = webOrigin(value);
  if (!origin) return null;
  const url = new URL(origin);
  // Chrome host match patterns are host-wide, not port-specific.
  return `${url.protocol}//${url.hostname}/*`;
}

export async function hasHostAccess(value?: string): Promise<boolean> {
  const pattern = originPattern(value);
  return pattern
    ? chrome.permissions.contains({ origins: [pattern] })
    : false;
}

export function matchesScope(
  scope: CaptureScope | undefined,
  tabId: number,
  pageUrl?: string,
  initiator?: string,
): boolean {
  return (
    !!scope &&
    scope.tabId === tabId &&
    webOrigin(pageUrl) === scope.origin &&
    webOrigin(initiator) === scope.origin
  );
}

export function isReplayable(
  method: string,
  statusCode: number,
  type: string,
): boolean {
  return (
    method === "GET" &&
    statusCode === 200 &&
    type !== "main_frame" &&
    type !== "sub_frame"
  );
}

export function isSafeSubtitleMime(contentType: string): boolean {
  const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return [
    "",
    "application/octet-stream",
    "text/plain",
    "text/vtt",
    "application/vtt",
    "application/x-subrip",
    "text/srt",
    "application/srt",
    "application/ttml+xml",
    "application/dfxp+xml",
    "text/x-ssa",
    "text/x-ass",
    "application/ass",
    "application/json",
    "text/json",
    "application/xml",
    "text/xml",
  ].includes(mime);
}
