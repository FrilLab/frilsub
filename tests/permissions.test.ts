import { describe, expect, it } from "vitest";
import {
  isReplayable,
  isSafeSubtitleMime,
  matchesScope,
  originPattern,
  webOrigin,
} from "../lib/permissions";

describe("capture permissions", () => {
  it("requires the armed tab and exact top-level and initiating origins", () => {
    const scope = { tabId: 1, origin: "https://site.test" };
    expect(matchesScope(scope, 1, "https://site.test/a", scope.origin)).toBe(
      true,
    );
    expect(matchesScope(scope, 2, scope.origin, scope.origin)).toBe(false);
    expect(matchesScope(scope, 1, "https://other.test", scope.origin)).toBe(
      false,
    );
    expect(matchesScope(scope, 1, scope.origin, "https://other.test")).toBe(
      false,
    );
    expect(matchesScope(scope, 1, scope.origin)).toBe(false);
  });

  it("rejects userinfo and non-web URLs; distinguishes origin from host grant", () => {
    expect(webOrigin("https://user:pass@site.test/a")).toBeNull();
    expect(webOrigin("file:///tmp/a")).toBeNull();
    expect(webOrigin("http://localhost:8080/a")).toBe("http://localhost:8080");
    expect(originPattern("http://localhost:8080/a")).toBe("http://localhost/*");
  });

  it("only replays successful GET subresources and permits subtitle MIME types", () => {
    expect(isReplayable("GET", 200, "xmlhttprequest")).toBe(true);
    expect(isReplayable("POST", 200, "xmlhttprequest")).toBe(false);
    expect(isReplayable("GET", 206, "xmlhttprequest")).toBe(false);
    expect(isReplayable("GET", 200, "main_frame")).toBe(false);
    expect(isReplayable("GET", 200, "image")).toBe(false);
    expect(isReplayable("GET", 200, "script")).toBe(false);
    expect(isReplayable("GET", 200, "stylesheet")).toBe(false);
    expect(isReplayable("GET", 200, "media")).toBe(true);
    expect(isReplayable("GET", 200, "other")).toBe(true);
    expect(isSafeSubtitleMime("text/vtt; charset=utf-8")).toBe(true);
    expect(isSafeSubtitleMime("text/html")).toBe(false);
    expect(isSafeSubtitleMime("application/javascript")).toBe(false);
  });
});
