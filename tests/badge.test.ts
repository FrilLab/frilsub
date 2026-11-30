import { afterEach, describe, expect, it, vi } from "vitest";
import { setTabBadge } from "../lib/badge";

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
