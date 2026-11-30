import { describe, expect, it } from "vitest";
import { badgeText } from "../lib/badge";
import {
  addSite,
  canCapture,
  normalizeSettings,
} from "../lib/detection-state";
import { isExtensionMessage } from "../lib/messaging";

describe("session detection policy", () => {
  it("defaults to off and never enrolls all hosts", () => {
    expect(normalizeSettings(undefined)).toEqual({ enabled: false, sites: [] });
    expect(
      normalizeSettings({
        enabled: true,
        sites: ["https://*/*", "https://site.test", "https://site.test"],
      }),
    ).toEqual({ enabled: true, sites: ["https://site.test"] });
  });

  it("allows only explicitly enrolled origins while enabled", () => {
    const settings = addSite({ enabled: true, sites: [] }, "https://site.test");
    expect(canCapture(settings, "https://site.test")).toBe(true);
    expect(canCapture(settings, "https://cdn.test")).toBe(false);
    expect(canCapture(settings, "https://site.test:8080")).toBe(false);
    expect(canCapture({ ...settings, enabled: false }, "https://site.test")).toBe(
      false,
    );
  });

  it("uses a blank badge for an empty tab and validates control messages", () => {
    expect(badgeText(0)).toBe("");
    expect(badgeText(12)).toBe("12");
    expect(
      isExtensionMessage({ type: "SET_ENABLED", tabId: 1, enabled: true }),
    ).toBe(true);
    expect(
      isExtensionMessage({ type: "SET_ENABLED", tabId: 1, enabled: "true" }),
    ).toBe(false);
    expect(isExtensionMessage({ type: "ENABLE_SITE", tabId: 1 })).toBe(false);
  });
});
