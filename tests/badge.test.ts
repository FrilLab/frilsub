import { afterEach, describe, expect, it, vi } from "vitest";
import { setTabAppearance, setTabBadge } from "../lib/badge";

afterEach(() => vi.unstubAllGlobals());

describe("tab badge colors", () => {
  it("uses the brand yellow text on a dark background", async () => {
    const action = {
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeTextColor: vi.fn(async () => undefined),
      setBadgeText: vi.fn(async () => undefined),
    };
    vi.stubGlobal("chrome", { action });
    await setTabBadge(7, 3);
    expect(action.setBadgeBackgroundColor).toHaveBeenCalledWith({
      tabId: 7,
      color: "#171717",
    });
    expect(action.setBadgeTextColor).toHaveBeenCalledWith({
      tabId: 7,
      color: "#ffcd49",
    });
    expect(action.setBadgeText).toHaveBeenCalledWith({ tabId: 7, text: "3" });
  });

  it("still updates and clears badges without the Chrome 110 text color API", async () => {
    const action = {
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeText: vi.fn(async () => undefined),
    };
    vi.stubGlobal("chrome", { action });
    await setTabBadge(7, 2);
    await setTabBadge(7, 0);
    expect(action.setBadgeText).toHaveBeenNthCalledWith(1, {
      tabId: 7,
      text: "2",
    });
    expect(action.setBadgeText).toHaveBeenNthCalledWith(2, {
      tabId: 7,
      text: "",
    });
  });
});

describe("tab action appearance", () => {
  it("distinguishes ON with zero subtitles from OFF and clears stale counts", async () => {
    const action = {
      setIcon: vi.fn(async () => undefined),
      setTitle: vi.fn(async () => undefined),
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeText: vi.fn(async () => undefined),
    };
    vi.stubGlobal("chrome", {
      action,
      i18n: { getMessage: (key: string) => key },
    });
    await setTabAppearance(7, true, 0);
    await setTabAppearance(8, false, 3);
    expect(action.setIcon).toHaveBeenNthCalledWith(1, {
      tabId: 7,
      path: { 16: "/icon/16.png", 32: "/icon/32.png" },
    });
    expect(action.setIcon).toHaveBeenNthCalledWith(2, {
      tabId: 8,
      path: { 16: "/icon/off-16.png", 32: "/icon/off-32.png" },
    });
    expect(action.setTitle).toHaveBeenNthCalledWith(1, {
      tabId: 7,
      title: "actionTitleOn",
    });
    expect(action.setTitle).toHaveBeenNthCalledWith(2, {
      tabId: 8,
      title: "actionTitleOff",
    });
    expect(action.setBadgeText).toHaveBeenNthCalledWith(1, {
      tabId: 7,
      text: "",
    });
    expect(action.setBadgeText).toHaveBeenNthCalledWith(2, {
      tabId: 8,
      text: "",
    });
  });
});
