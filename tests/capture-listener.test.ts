import { afterEach, describe, expect, it, vi } from "vitest";
import { createCaptureListener } from "../lib/capture-listener";

function setup(granted: boolean) {
  const listeners = new Set<unknown>();
  const event = {
    hasListener: vi.fn((callback: unknown) => listeners.has(callback)),
    addListener: vi.fn((callback: unknown) => {
      listeners.add(callback);
    }),
    removeListener: vi.fn((callback: unknown) => {
      listeners.delete(callback);
    }),
  };
  const contains = vi.fn(async () => granted);
  vi.stubGlobal("chrome", {
    permissions: { contains },
    webRequest: { onHeadersReceived: event },
  });
  const callback = vi.fn();
  return {
    event,
    contains,
    callback,
    capture: createCaptureListener(callback),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("optional host capture listener lifecycle", () => {
  it("does not register on fresh installation without host access", async () => {
    const { capture, event } = setup(false);
    expect(await capture.sync()).toBe(false);
    expect(event.addListener).not.toHaveBeenCalled();
  });

  it("registers after grant and never duplicates a listener", async () => {
    const { capture, event, contains, callback } = setup(false);
    await capture.sync();
    contains.mockResolvedValue(true);
    expect(await capture.sync()).toBe(true);
    expect(await capture.sync()).toBe(true);
    expect(event.addListener).toHaveBeenCalledExactlyOnceWith(
      callback,
      { urls: ["http://*/*", "https://*/*"] },
      ["responseHeaders"],
    );
  });

  it("restores on worker initialization with existing grants", async () => {
    const { capture, event } = setup(true);
    expect(await capture.sync()).toBe(true);
    expect(event.addListener).toHaveBeenCalledTimes(1);
  });

  it("detaches on revocation and can register again after approval", async () => {
    const { capture, event, contains, callback } = setup(true);
    await capture.sync();
    capture.detach();
    contains.mockResolvedValue(false);
    expect(await capture.sync()).toBe(false);
    expect(event.removeListener).toHaveBeenCalledWith(callback);
    contains.mockResolvedValue(true);
    expect(await capture.sync()).toBe(true);
    expect(event.addListener).toHaveBeenCalledTimes(2);
  });

  it("invalidates a grant check in flight when permissions are revoked", async () => {
    const { capture, event, contains } = setup(true);
    let resolve: (value: boolean) => void = () => undefined;
    contains.mockImplementationOnce(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
    );
    const pending = capture.sync();
    capture.detach();
    resolve(true);
    expect(await pending).toBe(false);
    expect(event.addListener).not.toHaveBeenCalled();
  });
});
