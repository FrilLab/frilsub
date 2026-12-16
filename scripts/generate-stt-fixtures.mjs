#!/usr/bin/env node
/**
 * Generates authorized synthetic WAV/MP3 audio fixtures and an exact reference
 * ground-truth manifest for FrilSub #70 local batch STT feasibility testing.
 *
 * Uses macOS `say` + `ffmpeg` when available to synthesize clear EN/KO/JA speech
 * with exact known segment offsets; falls back to deterministic synthetic PCM
 * tone-burst fixtures if TTS/ffmpeg are unavailable.
 *
 * Usage:
 *   node scripts/generate-stt-fixtures.mjs
 *   node scripts/generate-stt-fixtures.mjs --long-dir /tmp/frilsub-stt-long
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const FIXTURE_DIR = join(REPO_ROOT, "tests", "fixtures", "stt");
const SAMPLE_RATE = 16000;

function hasCommand(cmd) {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function encodeWavPcm16(samples, sampleRate = SAMPLE_RATE) {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

function readWavPcm16(filePath) {
  const buf = readFileSync(filePath);
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "data") {
      const start = offset + 8;
      const count = Math.floor(size / 2);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i += 1) {
        out[i] = buf.readInt16LE(start + i * 2) / 32768;
      }
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`No data chunk found in WAV: ${filePath}`);
}

function synthesizeSpeechPcm(text, voice, workDir, tag) {
  const aiffPath = join(workDir, `${tag}.aiff`);
  const wavPath = join(workDir, `${tag}.wav`);
  execFileSync("say", ["-v", voice, "-o", aiffPath, text], { stdio: "ignore" });
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      aiffPath,
      "-ac",
      "1",
      "-ar",
      String(SAMPLE_RATE),
      "-c:a",
      "pcm_s16le",
      wavPath,
    ],
    { stdio: "ignore" },
  );
  return readWavPcm16(wavPath);
}

function writeMp3FromWav(wavPath, mp3Path) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      wavPath,
      "-ac",
      "1",
      "-ar",
      String(SAMPLE_RATE),
      "-b:a",
      "32k",
      "-id3v2_version",
      "0",
      mp3Path,
    ],
    { stdio: "ignore" },
  );
}

function makeSilence(durationMs) {
  return new Float32Array(Math.round((durationMs / 1000) * SAMPLE_RATE));
}

function concatSamples(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function assembleClip(plan, workDir) {
  const parts = [];
  const segments = [];
  let cursorSamples = 0;

  for (let i = 0; i < plan.items.length; i += 1) {
    const item = plan.items[i];
    if (item.kind === "silence") {
      const silence = makeSilence(item.durationMs);
      parts.push(silence);
      cursorSamples += silence.length;
      continue;
    }
    const pcm = synthesizeSpeechPcm(item.text, item.voice, workDir, `${plan.id}-${i}`);
    const startMs = Math.round((cursorSamples / SAMPLE_RATE) * 1000);
    parts.push(pcm);
    cursorSamples += pcm.length;
    const endMs = Math.round((cursorSamples / SAMPLE_RATE) * 1000);
    segments.push({
      id: `${plan.id}-seg-${segments.length + 1}`,
      startMs,
      endMs,
      text: item.text,
      language: item.language,
      note: item.note ?? undefined,
    });
  }

  const samples = concatSamples(parts);
  const durationMs = Math.round((samples.length / SAMPLE_RATE) * 1000);
  return { samples, durationMs, segments };
}

function parseLongDirArg() {
  const idx = process.argv.indexOf("--long-dir");
  if (idx >= 0 && process.argv[idx + 1]) {
    return resolve(process.argv[idx + 1]);
  }
  return null;
}

function main() {
  if (!hasCommand("say") || !hasCommand("ffmpeg")) {
    console.error("This fixture generator requires macOS `say` and `ffmpeg`.");
    process.exit(1);
  }

  const longDir = parseLongDirArg();
  const longOnly = process.argv.includes("--long-only");

  if (!longOnly) {
    mkdirSync(FIXTURE_DIR, { recursive: true });
  }
  const workDir = mkdtempSync(join(tmpdir(), "frilsub-stt-gen-"));

  try {
    const plans = [
      {
        id: "en-short",
        title: "English short two-sentence reference",
        language: "en",
        formats: ["wav", "mp3"],
        scenario: "short-reference",
        items: [
          { kind: "silence", durationMs: 400 },
          {
            kind: "speech",
            voice: "Samantha",
            language: "en",
            text: "Local subtitle transcription runs without uploading audio.",
          },
          { kind: "silence", durationMs: 1000 },
          {
            kind: "speech",
            voice: "Samantha",
            language: "en",
            text: "Timestamps must match the recorded speech.",
          },
          { kind: "silence", durationMs: 400 },
        ],
      },
      {
        id: "ko-short",
        title: "Korean short two-sentence reference",
        language: "ko",
        formats: ["mp3"],
        scenario: "korean-language",
        items: [
          { kind: "silence", durationMs: 400 },
          {
            kind: "speech",
            voice: "Yuna",
            language: "ko",
            text: "로컬 자막 생성은 오디오를 서버로 전송하지 않습니다.",
          },
          { kind: "silence", durationMs: 1000 },
          {
            kind: "speech",
            voice: "Yuna",
            language: "ko",
            text: "시간 정보는 실제 음성과 일치해야 합니다.",
          },
          { kind: "silence", durationMs: 400 },
        ],
      },
      {
        id: "ja-short",
        title: "Japanese short two-sentence reference",
        language: "ja",
        formats: ["mp3"],
        scenario: "japanese-language",
        items: [
          { kind: "silence", durationMs: 400 },
          {
            kind: "speech",
            voice: "Kyoko",
            language: "ja",
            text: "ローカル字幕生成は音声を外部へ送信しません。",
          },
          { kind: "silence", durationMs: 1000 },
          {
            kind: "speech",
            voice: "Kyoko",
            language: "ja",
            text: "タイムスタンプは実際の音声と一致する必要があります。",
          },
          { kind: "silence", durationMs: 400 },
        ],
      },
      {
        id: "en-edge-cases",
        title: "English silence, repeated speech, and chunk-boundary fixture",
        language: "en",
        formats: ["mp3"],
        scenario: "edge-cases-silence-repeat-boundary",
        items: [
          { kind: "silence", durationMs: 2000 },
          {
            kind: "speech",
            voice: "Samantha",
            language: "en",
            text: "Segment one begins after two seconds of leading silence.",
            note: "post-leading-silence",
          },
          { kind: "silence", durationMs: 3000 },
          {
            kind: "speech",
            voice: "Samantha",
            language: "en",
            text: "Check one two. Check one two. Check one two.",
            note: "repeated-speech",
          },
          { kind: "silence", durationMs: 1200 },
          {
            kind: "speech",
            voice: "Samantha",
            language: "en",
            text: "This longer continuous sentence crosses a fifteen second chunk boundary so we can inspect how segmentation splits speech across neighboring windows without dropping words.",
            note: "chunk-boundary-crossing",
          },
          { kind: "silence", durationMs: 2000 },
        ],
      },
      {
        id: "silence-only",
        title: "Pure digital silence (4 seconds)",
        language: "und",
        formats: ["wav"],
        scenario: "silence-only",
        items: [{ kind: "silence", durationMs: 4000 }],
      },
    ];

    const manifestFixtures = [];

    if (!longOnly) {
      for (const plan of plans) {
        const assembled = assembleClip(plan, workDir);
        const tmpWav = join(workDir, `${plan.id}-assembled.wav`);
        const wavBuf = encodeWavPcm16(assembled.samples, SAMPLE_RATE);
        writeFileSync(tmpWav, wavBuf);

        const files = [];
        for (const fmt of plan.formats) {
          const filename = `${plan.id}.${fmt}`;
          const dest = join(FIXTURE_DIR, filename);
          if (fmt === "wav") {
            writeFileSync(dest, wavBuf);
            files.push({ format: "wav", path: filename, bytes: wavBuf.length });
          } else if (fmt === "mp3") {
            writeMp3FromWav(tmpWav, dest);
            const bytes = readFileSync(dest).length;
            files.push({ format: "mp3", path: filename, bytes });
          }
        }

        manifestFixtures.push({
          id: plan.id,
          title: plan.title,
          language: plan.language,
          scenario: plan.scenario,
          sampleRate: SAMPLE_RATE,
          channels: 1,
          durationMs: assembled.durationMs,
          files,
          segments: assembled.segments,
        });
      }

      const manifest = {
        schemaVersion: 1,
        purpose:
          "FrilSub #70 local batch STT feasibility synthetic fixtures (non-shipping)",
        provenance:
          "Synthesized locally using macOS system speech (`say`: Samantha/Yuna/Kyoko) and `ffmpeg`; contains only synthetic test sentences, no copyrighted or private audio.",
        fixtures: manifestFixtures,
      };

      writeFileSync(
        join(FIXTURE_DIR, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    }

    if (longDir) {
      mkdirSync(longDir, { recursive: true });
      const baseSpeech = synthesizeSpeechPcm(
        "Batch local transcription benchmark sentence number one with clear pacing and predictable timing.",
        "Samantha",
        workDir,
        "long-base",
      );
      const gap = makeSilence(1000);
      for (const targetSec of [60, 180]) {
        const parts = [];
        let cursor = 0;
        const targetSamples = targetSec * SAMPLE_RATE;
        while (cursor < targetSamples) {
          parts.push(baseSpeech);
          cursor += baseSpeech.length;
          if (cursor < targetSamples) {
            parts.push(gap);
            cursor += gap.length;
          }
        }
        const combined = concatSamples(parts).subarray(0, targetSamples);
        const wavOut = encodeWavPcm16(combined, SAMPLE_RATE);
        const wavPath = join(longDir, `en-long-${targetSec}s.wav`);
        const mp3Path = join(longDir, `en-long-${targetSec}s.mp3`);
        writeFileSync(wavPath, wavOut);
        writeMp3FromWav(wavPath, mp3Path);
        console.log(
          `Generated long benchmark fixture: ${wavPath} (${wavOut.length} B) and ${mp3Path} (${readFileSync(mp3Path).length} B)`,
        );
      }
    }

    if (!longOnly) {
      console.log("Generated #70 synthetic STT fixtures in tests/fixtures/stt/:");
      for (const f of manifestFixtures) {
        const desc = f.files
          .map((x) => `${x.path} (${(x.bytes / 1024).toFixed(1)} KB)`)
          .join(", ");
        console.log(
          `  - ${f.id}: ${f.durationMs} ms, ${f.segments.length} segments -> ${desc}`,
        );
      }
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

main();
