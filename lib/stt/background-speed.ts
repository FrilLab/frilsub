/**
 * Chrome gives a hidden tab's process low CPU priority, which roughly halves
 * local transcription speed while the user watches the video. A process with an
 * open audio output keeps normal priority, so a silent one is held while a job
 * runs and released as soon as none does. Nothing is recorded or audible, and
 * a failure only means the job runs slower.
 */
let silence: AudioContext | null = null;

export function setBackgroundSpeed(active: boolean): void {
  if (!active) {
    const context = silence;
    silence = null;
    void context?.close().catch(() => undefined);
    return;
  }
  if (silence || typeof AudioContext === "undefined") return;
  try {
    silence = new AudioContext({ latencyHint: "playback" });
    const source = silence.createConstantSource();
    const gain = silence.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(silence.destination);
    source.start();
    void silence.resume().catch(() => undefined);
  } catch {
    silence = null;
  }
}
