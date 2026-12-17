// Posts mono blocks of the audio it receives, stamped with their context time.
const BLOCK_SAMPLES = 1600;

class TabAudioTap extends AudioWorkletProcessor {
  block = new Float32Array(BLOCK_SAMPLES);
  filled = 0;

  process([input]) {
    const frames = input[0]?.length ?? 0;
    for (let i = 0; i < frames; i += 1) {
      let sum = 0;
      for (const channel of input) sum += channel[i];
      this.block[this.filled] = sum / input.length;
      this.filled += 1;
      if (this.filled === BLOCK_SAMPLES) {
        const endTime = currentTime + (i + 1) / sampleRate;
        this.port.postMessage({ samples: this.block, endTime }, [
          this.block.buffer,
        ]);
        this.block = new Float32Array(BLOCK_SAMPLES);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("frilsub-tab-audio-tap", TabAudioTap);
