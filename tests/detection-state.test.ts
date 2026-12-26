import { describe, expect, it } from "vitest";
import { validActivation } from "../lib/activation";
import { badgeText } from "../lib/badge";
import {
  addSite,
  canCapture,
  detectionHintKey,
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
    expect(
      canCapture({ ...settings, enabled: false }, "https://site.test"),
    ).toBe(false);
  });

  it("explains the OFF state and never asks to turn ON an unsupported page", () => {
    const origin = "https://site.test";
    expect(detectionHintKey(null, false)).toBeNull();
    expect(detectionHintKey({ enabled: true, origin }, true)).toBeNull();
    expect(detectionHintKey({ enabled: true, origin }, false)).toBe(
      "siteInactive",
    );
    expect(detectionHintKey({ enabled: false, origin }, false)).toBe(
      "detectionPaused",
    );
    for (const enabled of [true, false]) {
      expect(detectionHintKey({ enabled, origin: null }, false)).toBe(
        "detectionUnsupportedPage",
      );
    }
  });

  it("uses a blank badge for an empty tab and validates control messages", () => {
    expect(badgeText(0)).toBe("");
    expect(badgeText(12)).toBe("12");
    expect(isExtensionMessage({ type: "STOP_DETECTION", tabId: 1 })).toBe(true);
    expect(isExtensionMessage({ type: "BEGIN_ACTIVATION", tabId: 1 })).toBe(
      false,
    );
    expect(isExtensionMessage({ type: "CANCEL_ACTIVATION", tabId: 1 })).toBe(
      false,
    );
  });
  it("bounds pending consent to the exact origin, tab and time", () => {
    const intent = {
      id: "intent",
      tabId: 1,
      origin: "https://site.test",
      createdAt: 1000,
    };
    expect(validActivation(intent, 1001)).toBe(true);
    expect(validActivation(intent, 121001)).toBe(false);
    expect(validActivation(intent, 999)).toBe(false);
    expect(validActivation({ ...intent, origin: "https://*/*" }, 1001)).toBe(
      false,
    );
    expect(validActivation({ ...intent, tabId: -1 }, 1001)).toBe(false);
  });
});
