import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCaptureListener,
  releaseUnpairedCaptureAccess,
} from "../lib/capture-listener";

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
  const remove = vi.fn(async () => true);
  const api = {
    permissions: { contains, remove },
    webRequest: granted ? { onHeadersReceived: event } : undefined,
  };
  vi.stubGlobal("chrome", api);
  const callback = vi.fn(() => undefined);
  return {
    api,
    event,
    contains,
    remove,
    callback,
    capture: createCaptureListener(callback),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("optional host capture listener lifecycle", () => {
  it("does not register on fresh installation without host access", async () => {
    const { capture, event } = setup(false);
    expect(capture.attach()).toBe(false);
    expect(await capture.sync()).toBe(false);
    expect(event.addListener).not.toHaveBeenCalled();
  });

  it("registers after grant and never duplicates a listener", async () => {
    const { api, capture, event, contains, callback } = setup(false);
    await capture.sync();
    api.webRequest = { onHeadersReceived: event };
    contains.mockResolvedValue(true);
    expect(await capture.sync()).toBe(true);
    expect(await capture.sync()).toBe(true);
    expect(event.addListener).toHaveBeenCalledExactlyOnceWith(
      callback,
      { urls: ["http://*/*", "https://*/*"] },
      ["responseHeaders"],
    );
  });

  it("registers synchronously on a cold worker with the optional API", () => {
    const { capture, event, contains } = setup(true);
    expect(capture.attach()).toBe(true);
    expect(event.addListener).toHaveBeenCalledTimes(1);
    expect(contains).not.toHaveBeenCalled();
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

  it("returns false if registration rejects a partially retained grant", () => {
    const { capture, event } = setup(true);
    event.addListener.mockImplementationOnce(() => {
      throw new Error("host permission required");
    });
    expect(capture.attach()).toBe(false);
  });

  it("releases an orphaned API grant after host revocation", async () => {
    const { contains, remove } = setup(true);
    contains.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await releaseUnpairedCaptureAccess();
    expect(remove).toHaveBeenCalledWith({ permissions: ["webRequest"] });
  });

  it("retains the API grant while host access is intact", async () => {
    const { remove } = setup(true);
    await releaseUnpairedCaptureAccess();
    expect(remove).not.toHaveBeenCalled();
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
