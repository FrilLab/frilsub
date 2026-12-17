import { afterEach, describe, expect, it, vi } from "vitest";
import { setBackgroundSpeed } from "../lib/stt/background-speed";

describe("background transcription speed", () => {
  afterEach(() => {
    setBackgroundSpeed(false);
    vi.unstubAllGlobals();
  });

  it("holds one silent output only while work is active", () => {
    const close = vi.fn(async () => undefined);
    const gain = { gain: { value: 1 }, connect: vi.fn() };
    const created = vi.fn();
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          created();
        }
        destination = {};
        createConstantSource = () => ({
          connect: () => gain,
          start: () => undefined,
        });
        createGain = () => gain;
        resume = async () => undefined;
        close = close;
      },
    );
    setBackgroundSpeed(true);
    setBackgroundSpeed(true);
    expect(created).toHaveBeenCalledTimes(1);
    expect(gain.gain.value).toBe(0);
    expect(close).not.toHaveBeenCalled();
    setBackgroundSpeed(false);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not stop a job when audio output is unavailable", () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("no device");
        }
      },
    );
    expect(() => setBackgroundSpeed(true)).not.toThrow();
  });
});
