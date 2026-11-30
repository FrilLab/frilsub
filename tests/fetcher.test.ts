import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSubtitle, MAX_BYTES, TIMEOUT_MS } from "../lib/subtitles/fetcher";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("original subtitle fetching", () => {
  it("preserves response bytes and infers an extension from content type", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x41, 0x0a]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(bytes, {
          headers: { "content-type": "text/vtt; charset=utf-8" },
        }),
      ),
    );
    const result = await fetchSubtitle(
      "https://cdn.example/caption?id=7",
      "caption",
      "unknown",
    );
    expect(result.text).toContain("A\n");
    expect([
      ...Uint8Array.from(atob(result.base64), (char) => char.charCodeAt(0)),
    ]).toEqual([...bytes]);
    expect(result.filename).toBe("caption.vtt");
  });

  it("rejects HTTP failures and oversized content before and during reads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("", { status: 403 })),
    );
    await expect(
      fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt"),
    ).rejects.toThrow("http403");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("x", {
          headers: { "content-length": String(MAX_BYTES + 1) },
        }),
      ),
    );
    await expect(
      fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt"),
    ).rejects.toThrow("responseTooLarge");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream)));
    await expect(
      fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt"),
    ).rejects.toThrow("responseTooLarge");
  });

  it("rejects HTML and supports external cancellation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("<html>login</html>", {
          headers: { "content-type": "text/html" },
        }),
      ),
    );
    await expect(
      fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt"),
    ).rejects.toThrow("requestFailed");
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt", controller.signal),
    ).rejects.toThrow("subtitleUnavailable");
  });

  it("rejects non-web URLs and times out stalled requests", async () => {
    await expect(
      fetchSubtitle("file:///etc/passwd", "a", "srt"),
    ).rejects.toThrow("invalidUrl");
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      ),
    );
    const timeout = fetchSubtitle("https://cdn.example/a.vtt", "a", "vtt");
    const timeoutExpectation = expect(timeout).rejects.toThrow("timeout");
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);
    await timeoutExpectation;
    vi.useRealTimers();
  });
});
