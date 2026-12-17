import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  normalizeTranslationLanguageTag,
} from "../../lib/ai/languages";
import { TranslatorSessionPool } from "../../lib/ai/session-pool";
import { detectSubtitleLanguage } from "../../lib/ai/subtitle-language";
import { translateSubtitleTrack } from "../../lib/ai/translation-job";
import {
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../../lib/ai/translation-route";
import {
  extractAudioFromBuffer,
  releaseExtractedAudio,
} from "../../lib/audio/extractor";
import { fetchAudioResource } from "../../lib/audio/fetcher";
import { loadSegmentedVodWindowedSource } from "../../lib/audio/segmented-vod";
import {
  createPcmWindowedAudioSource,
  createWavWindowedAudioSource,
  type WindowedAudioSource,
} from "../../lib/audio/windowed-decoder";
import { hasHostAccess } from "../../lib/permissions";
import { getDefaultLocalSttEngine } from "../../lib/stt/engine";
import {
  computeAudioFingerprint,
  createAudioFingerprintBuilder,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../../lib/stt/history";
import { WHISPER_AUTO_LANGUAGE } from "../../lib/stt/languages";
import {
  type ProgressiveJobSnapshot,
  runProgressiveWindowedSubtitleJob,
} from "../../lib/stt/progressive-pipeline";
import { WHISPER_BASE_Q8_REVISION } from "../../lib/stt/whisper-model";
import type { AudioEntry, ExtractedAudioSource } from "../../types/audio";
import type { RunnerRuntimeMessage, SubtitleTrack } from "../../types/subtitle";

type StartGenerationCommand = {
  type: "RUNNER_START_GENERATION";
  tabId: number;
  tabRevision: number;
  jobId: string;
  playerId: string | null;
  resource: AudioEntry;
  sourceLanguage: string;
  targetLanguage: string;
  withTranslation: boolean;
  allowSttModelDownload: boolean;
  allowTranslationDownload: boolean;
  priorityStartMs?: number;
  existingGeneratedRecords: readonly GeneratedTranscriptRecord[];
};

type StartTranslationCommand = {
  type: "RUNNER_START_TRANSLATION";
  tabId: number;
  tabRevision: number;
  jobId: string;
  playerId: string | null;
  sourceTrack: SubtitleTrack;
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  allowTranslationDownload: boolean;
  priorityStartMs?: number;
};

type CancelJobCommand = {
  type: "RUNNER_CANCEL_JOB";
  tabId: number;
  jobId?: string;
};

type PlayheadSeekCommand = {
  type: "RUNNER_PLAYHEAD_SEEK";
  tabId: number;
  timeMs: number;
};

type RunnerCommand =
  | StartGenerationCommand
  | StartTranslationCommand
  | CancelJobCommand
  | PlayheadSeekCommand
  | { type: "RUNNER_PING" };

interface ActiveRunnerTask {
  readonly tabId: number;
  readonly tabRevision: number;
  readonly jobId: string;
  readonly playerId: string | null;
  readonly controller: AbortController;
  label: string;
  statusText: string;
  pendingConsent?:
    | {
        kind: "stt" | "translation";
        promptText: string;
        buttonText: string;
        onConfirm: () => void;
        onCancel: () => void;
      }
    | undefined;
}

const activeTasks = new Map<number, ActiveRunnerTask>();
const livePlayheadByTab = new Map<number, number>();
const translatorPool = new TranslatorSessionPool();
let idleCloseTimer: number | null = null;

/**
 * Enforces one active heavy AI workload at a time across tabs by default so
 * concurrent Whisper/Translator sessions cannot exhaust browser RAM/GPU.
 */
function cancelOtherHeavyTasks(targetTabId: number) {
  for (const [tabId, task] of Array.from(activeTasks.entries())) {
    if (tabId !== targetTabId) {
      cancelTask(tabId, task.jobId);
    }
  }
}

const msg = (key: string, sub?: string) =>
  chrome.i18n.getMessage(key, sub) || key;

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function sendUpdate(
  payload: Omit<
    Extract<RunnerRuntimeMessage, { type: "RUNNER_JOB_UPDATE" }>,
    "type"
  >,
) {
  void chrome.runtime
    .sendMessage({
      type: "RUNNER_JOB_UPDATE",
      ...payload,
    } satisfies RunnerRuntimeMessage)
    .catch(() => undefined);
}

async function resolveTargetLanguageForJob(
  job: Pick<
    StartGenerationCommand | StartTranslationCommand,
    "tabId" | "tabRevision" | "jobId" | "targetLanguage"
  >,
  sourceLanguage: string,
): Promise<string> {
  try {
    const response = (await chrome.runtime.sendMessage({
      type: "RUNNER_RESOLVE_TARGET_LANGUAGE",
      tabId: job.tabId,
      tabRevision: job.tabRevision,
      jobId: job.jobId,
      sourceLanguage,
    } satisfies RunnerRuntimeMessage)) as {
      ok?: boolean;
      targetLanguage?: unknown;
    } | null;
    const normalized =
      response?.ok && typeof response.targetLanguage === "string"
        ? normalizeTranslationLanguageTag(response.targetLanguage)
        : null;
    return normalized ?? job.targetLanguage;
  } catch {
    return job.targetLanguage;
  }
}

function scheduleIdleCloseCheck() {
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  if (activeTasks.size > 0) return;
  idleCloseTimer = window.setTimeout(() => {
    if (activeTasks.size === 0) {
      // Ask background to close ONLY the unlisted runner tab after verifying it
      // is not the user's video tab or the last tab in a browser window.
      void chrome.runtime
        .sendMessage({
          type: "RUNNER_IDLE_CLOSE",
        } satisfies RunnerRuntimeMessage)
        .catch(() => undefined);
    }
  }, 4_000);
}

function renderRunnerUi() {
  const subtitleEl = document.getElementById("runner-subtitle");
  const listEl = document.getElementById("runner-tasks");
  if (!subtitleEl || !listEl) return;

  subtitleEl.textContent =
    activeTasks.size > 0
      ? msg("runnerActiveSubtitle")
      : msg("runnerIdleSubtitle");
  listEl.textContent = "";

  for (const task of activeTasks.values()) {
    const card = document.createElement("div");
    card.className = "task";

    const text = document.createElement("p");
    text.className = "task-text";
    text.textContent = task.pendingConsent
      ? task.pendingConsent.promptText
      : task.label;

    const meta = document.createElement("p");
    meta.className = "task-meta";
    meta.textContent = task.statusText;

    const actions = document.createElement("div");
    actions.className = "actions";

    if (task.pendingConsent) {
      const consent = task.pendingConsent;
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary";
      confirmBtn.textContent = consent.buttonText;
      confirmBtn.addEventListener("click", () => {
        // Direct user click supplies genuine Chrome user activation.
        consent.onConfirm();
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.textContent = msg("cancelAi");
      cancelBtn.addEventListener("click", () => consent.onCancel());
      actions.append(confirmBtn, cancelBtn);
    } else {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.textContent = msg("cancelAi");
      cancelBtn.addEventListener("click", () => {
        cancelTask(task.tabId, task.jobId);
      });
      actions.append(cancelBtn);
    }

    card.append(text, meta, actions);
    listEl.append(card);
  }
}

function cancelTask(tabId: number, jobId?: string) {
  const existing = activeTasks.get(tabId);
  if (!existing) return;
  if (jobId && existing.jobId !== jobId) return;
  existing.controller.abort();
  activeTasks.delete(tabId);
  sendUpdate({
    tabId: existing.tabId,
    tabRevision: existing.tabRevision,
    jobId: existing.jobId,
    playerId: existing.playerId,
    status: "cancelled",
  });
  renderRunnerUi();
  scheduleIdleCloseCheck();
}

function mapKnownErrorKey(error: unknown, fallback: string): string {
  const key = error instanceof Error ? error.message : "";
  if (key === "audioUnsupportedDrm") return "mediaUnsupportedDrm";
  if (key === "audioUnsupportedLive") return "mediaUnsupportedLive";
  const known = [
    "timeout",
    "permissionDenied",
    "invalidUrl",
    "audioUnavailable",
    "audioUnsupportedStream",
    "audioUnsupportedCodec",
    "audioTooLarge",
    "audioTooLong",
    "audioEmpty",
    "audioCancelled",
    "audioDecoderUnavailable",
    "http403",
    "http404",
    "http429",
    "http500",
    "languageUndetermined",
    "languageUnavailable",
    "translationRouteSameLanguage",
    "translationRouteUnavailable",
    "translationFailed",
    "sttUnavailable",
    "sttFailed",
    "sttNoSpeech",
    "sttLanguageRequired",
    "sttIntegrityFailed",
  ];
  return known.includes(key) ? key : fallback;
}

async function executeGenerationInsideTask(
  task: ActiveRunnerTask,
  cmd: StartGenerationCommand,
) {
  const { controller } = task;
  let extracted: ExtractedAudioSource | null = null;
  let windowedSource: WindowedAudioSource | null = null;
  const isCurrent = () =>
    activeTasks.get(cmd.tabId)?.jobId === cmd.jobId &&
    !controller.signal.aborted;

  const finishCleanup = () => {
    windowedSource?.releaseAll();
    windowedSource = null;
    releaseExtractedAudio(extracted);
    extracted = null;
    if (activeTasks.get(cmd.tabId)?.jobId === cmd.jobId) {
      activeTasks.delete(cmd.tabId);
    }
    renderRunnerUi();
    scheduleIdleCloseCheck();
  };

  try {
    const engine = getDefaultLocalSttEngine();
    const sttLang = cmd.sourceLanguage || WHISPER_AUTO_LANGUAGE;
    const cap = await engine.checkAvailability(sttLang);
    if (!isCurrent()) return;

    if (cap.state === "unsupported" || cap.state === "unavailable") {
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: cap.reasonCode ?? cap.state,
        errorKey: "sttUnavailable",
      });
      finishCleanup();
      return;
    }

    if (
      (cap.state === "downloadable" || cap.state === "failure") &&
      !cmd.allowSttModelDownload
    ) {
      const sizeMb = cap.modelSizeBytes
        ? `${Math.round(cap.modelSizeBytes / (1024 * 1024))} MB`
        : "76 MB";
      task.pendingConsent = {
        kind: "stt",
        promptText: msg("sttConsentPrompt", sizeMb),
        buttonText: msg("downloadAndGenerate"),
        onConfirm: () => {
          task.pendingConsent = undefined;
          renderRunnerUi();
          // Resume on the same active task & jobId without emitting cancelled.
          void executeGenerationInsideTask(task, {
            ...cmd,
            allowSttModelDownload: true,
          });
        },
        onCancel: () => cancelTask(cmd.tabId, cmd.jobId),
      };
      task.statusText = sizeMb;
      renderRunnerUi();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "needs_stt_consent",
        ...(cap.modelSizeBytes
          ? { pendingModelSizeBytes: cap.modelSizeBytes }
          : {}),
      });
      return;
    }

    if (cap.state !== "ready" && engine.downloadModel) {
      task.statusText = msg("aiState_downloading");
      renderRunnerUi();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "downloading_stt",
        progressText: msg("aiState_downloading"),
      });
      const downloaded = await engine.downloadModel({
        signal: controller.signal,
        onStateChange: (nextCap) => {
          if (!isCurrent()) return;
          if (nextCap.state === "downloading") {
            const downloadPercent = Math.max(
              0,
              Math.min(100, Math.round((nextCap.progress ?? 0) * 100)),
            );
            const progressText = `${msg("aiState_downloading")} · ${downloadPercent}%`;
            task.statusText = progressText;
            renderRunnerUi();
            sendUpdate({
              tabId: cmd.tabId,
              tabRevision: cmd.tabRevision,
              jobId: cmd.jobId,
              playerId: cmd.playerId,
              status: "downloading_stt",
              progressText,
              downloadPercent,
            });
          }
        },
      });
      if (!isCurrent()) return;
      if (downloaded.state !== "ready") {
        sendUpdate({
          tabId: cmd.tabId,
          tabRevision: cmd.tabRevision,
          jobId: cmd.jobId,
          playerId: cmd.playerId,
          status: "error",
          errorCode: downloaded.reasonCode ?? downloaded.state,
          errorKey:
            downloaded.reasonCode === "model_integrity_failed"
              ? "sttIntegrityFailed"
              : "sttFailed",
        });
        finishCleanup();
        return;
      }
    }

    // Fetch & decode authorized recorded media offline.
    task.statusText = msg("audioStage_fetching");
    renderRunnerUi();
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: "extracting",
      progressText: msg("audioStage_fetching"),
    });

    const baseAudioMeta = {
      id: cmd.resource.id,
      sourceType: "detected-resource" as const,
      name: cmd.resource.name,
      format: cmd.resource.format,
      kind: cmd.resource.kind,
      ...(cmd.resource.pageOrigin
        ? { pageOrigin: cmd.resource.pageOrigin }
        : {}),
      timelineOffsetMs: cmd.resource.timelineOffsetMs ?? 0,
    };

    let fingerprint: string | null = null;
    if (
      cmd.resource.kind === "hls-manifest" ||
      cmd.resource.kind === "dash-manifest"
    ) {
      // Unencrypted on-demand HLS/DASH VOD pipeline: fetches & decodes strictly
      // one bounded ~25s window at a time without downloading the full stream.
      windowedSource = await loadSegmentedVodWindowedSource(
        cmd.resource.url,
        cmd.resource.kind,
        baseAudioMeta,
        { signal: controller.signal, authorizeUrl: hasHostAccess },
      );
      if (!isCurrent()) {
        finishCleanup();
        return;
      }
      // Segmented media is fetched on demand. Skip transcript cache identity
      // here rather than reading every segment up front or fingerprinting only
      // a short prefix of the recording.
    } else {
      let fetched: Awaited<ReturnType<typeof fetchAudioResource>> | null =
        await fetchAudioResource(cmd.resource.url, controller.signal);
      if (!isCurrent()) {
        fetched = null;
        finishCleanup();
        return;
      }

      // Format-aware bounded decoding: RIFF/WAVE PCM-16 decodes strictly one 25s
      // window at a time without allocating a full-duration decoded PCM buffer.
      const wavWindowed = createWavWindowedAudioSource(
        fetched.buffer,
        baseAudioMeta,
      );
      if (wavWindowed) {
        windowedSource = wavWindowed;
        const fingerprintBuilder = createAudioFingerprintBuilder({
          sourceType: wavWindowed.meta.sourceType,
          format: wavWindowed.meta.format,
          timelineOffsetMs: wavWindowed.meta.timelineOffsetMs,
          ...(wavWindowed.meta.pageOrigin
            ? { pageOrigin: wavWindowed.meta.pageOrigin }
            : {}),
          sampleRate: wavWindowed.meta.sampleRate,
          durationMs: wavWindowed.meta.durationMs,
          byteLength: wavWindowed.meta.byteLength,
        });
        if (fingerprintBuilder) {
          // Hash the complete WAV content one decoded window at a time. This
          // keeps warm-cache identity safe without allocating full-duration PCM.
          for (const descriptor of wavWindowed.windows) {
            if (!isCurrent()) {
              finishCleanup();
              return;
            }
            const window = await wavWindowed.decodeWindow(descriptor.index);
            try {
              fingerprintBuilder.update(window.samples);
            } finally {
              wavWindowed.releaseWindow(window);
            }
          }
          fingerprint = fingerprintBuilder.finish();
        }
      } else {
        extracted = await extractAudioFromBuffer(
          fetched.buffer,
          baseAudioMeta,
          {
            signal: controller.signal,
            onStage: (stage) => {
              if (!isCurrent()) return;
              const progressText = msg(`audioStage_${stage}`);
              task.statusText = progressText;
              renderRunnerUi();
              sendUpdate({
                tabId: cmd.tabId,
                tabRevision: cmd.tabRevision,
                jobId: cmd.jobId,
                playerId: cmd.playerId,
                status: "extracting",
                progressText,
              });
            },
          },
        );
        // Immediately release compressed download buffer once decoded into mono PCM.
        fetched = null;
        if (!isCurrent()) {
          finishCleanup();
          return;
        }
        fingerprint = computeAudioFingerprint(extracted);
        windowedSource = createPcmWindowedAudioSource(extracted);
      }
    }
    if (!isCurrent()) {
      finishCleanup();
      return;
    }

    const sourceMeta = windowedSource.meta;
    const cachedMatch = fingerprint
      ? findMatchingGeneratedCache(cmd.existingGeneratedRecords, {
          sourceType: sourceMeta.sourceType,
          pageOrigin: sourceMeta.pageOrigin,
          audioFingerprint: fingerprint,
          durationMs: sourceMeta.durationMs,
          timelineOffsetMs: sourceMeta.timelineOffsetMs,
          modelRevision: WHISPER_BASE_Q8_REVISION,
          requestedLanguage: sttLang,
        })
      : null;

    const generatedFilename = `${sourceMeta.name}.vtt`;

    // Warm session cache hit: skip STT completely and translate only if requested.
    if (cachedMatch && cachedMatch.status !== "partial") {
      const baseTrack = cachedMatch.editedTrack ?? cachedMatch.recognizedTrack;
      const detectedLang =
        baseTrack.language ?? cachedMatch.cacheIdentity?.outputLanguage ?? "";
      const cacheTargetLanguage = cmd.withTranslation
        ? await resolveTargetLanguageForJob(cmd, detectedLang)
        : cmd.targetLanguage;
      if (!isCurrent()) return;
      const cachedTr = cmd.withTranslation
        ? findMatchingCachedTranslation(
            cachedMatch,
            baseTrack,
            cacheTargetLanguage,
            detectedLang,
          )
        : null;
      if (
        !cmd.withTranslation ||
        (cachedTr && cachedTr.status === "complete")
      ) {
        sendUpdate({
          tabId: cmd.tabId,
          tabRevision: cmd.tabRevision,
          jobId: cmd.jobId,
          playerId: cmd.playerId,
          status: "completed",
          filename: cachedMatch.filename,
          detectedSourceLanguage: detectedLang,
          recognizedTrack: cachedMatch.recognizedTrack,
          ...(cachedTr
            ? {
                translatedTrack: cachedTr.translatedTrack,
                translationRouteKind: cachedTr.routeKind,
                translationFailedIds: cachedTr.failedIds,
                translationStage: "completed",
              }
            : { translationStage: "idle" }),
        });
        finishCleanup();
        return;
      }
      // Translate the cached transcript without re-running Whisper STT.
      windowedSource.releaseAll();
      windowedSource = null;
      releaseExtractedAudio(extracted);
      extracted = null;
      await executeTranslationInsideTask(
        task,
        {
          type: "RUNNER_START_TRANSLATION",
          tabId: cmd.tabId,
          tabRevision: cmd.tabRevision,
          jobId: cmd.jobId,
          playerId: cmd.playerId,
          sourceTrack: baseTrack,
          sourceLanguage: cmd.sourceLanguage,
          detectedSourceLanguage: detectedLang,
          targetLanguage: cacheTargetLanguage,
          allowTranslationDownload: cmd.allowTranslationDownload,
          ...(cmd.priorityStartMs !== undefined
            ? { priorityStartMs: cmd.priorityStartMs }
            : {}),
        },
        {
          recognizedTrackOverride: cachedMatch.recognizedTrack,
          filenameOverride: cachedMatch.filename,
        },
      );
      return;
    }

    const resumePartial =
      cachedMatch?.status === "partial" &&
      cachedMatch.recognizedTrack.timing === "timed" &&
      Array.isArray(cachedMatch.completedChunkIndices) &&
      cachedMatch.completedChunkIndices.length > 0
        ? cachedMatch
        : null;
    const partialTargetLanguage =
      resumePartial && cmd.withTranslation
        ? await resolveTargetLanguageForJob(
            cmd,
            resumePartial.recognizedTrack.language ?? cmd.sourceLanguage,
          )
        : cmd.targetLanguage;
    if (!isCurrent()) return;
    const cachedPartialTr = resumePartial
      ? findMatchingCachedTranslation(
          resumePartial,
          resumePartial.recognizedTrack,
          partialTargetLanguage,
          resumePartial.recognizedTrack.language,
        )
      : null;
    const initialTranslations =
      cachedPartialTr?.translatedTrack.timing === "timed"
        ? new Map(
            cachedPartialTr.translatedTrack.cues
              .filter((c) => c.text.trim().length > 0)
              .map((c) => [c.id, c.text]),
          )
        : undefined;

    let lastSnapSentAt = 0;
    let lastReportedTrStage = "";
    const pushProgressiveSnap = (snap: ProgressiveJobSnapshot) => {
      if (!isCurrent()) return;
      const nowMs = Date.now();
      const stageChanged = snap.translationStage !== lastReportedTrStage;
      const hasFirstCue =
        snap.completedOriginalCues === 1 || snap.completedTranslatedCues === 1;
      const isFinalPhase =
        snap.phase === "completed" ||
        snap.phase === "cancelled" ||
        snap.phase === "failed";
      // Throttle routine snapshots to avoid IPC/storage storms while always
      // delivering first cues, stage transitions, and final states immediately.
      if (
        !isFinalPhase &&
        !stageChanged &&
        !hasFirstCue &&
        nowMs - lastSnapSentAt < 250
      ) {
        return;
      }
      lastSnapSentAt = nowMs;
      lastReportedTrStage = snap.translationStage;

      const genText = `${msg("generatingSubtitles")} · ${formatDuration(snap.completedAudioDurationMs)} / ${formatDuration(snap.totalDurationMs)}`;
      const progressText =
        snap.mode === "generate-and-translate" &&
        snap.completedTranslatedCues > 0
          ? `${genText} · ${snap.completedTranslatedCues}/${snap.completedOriginalCues}`
          : genText;
      task.statusText = progressText;
      renderRunnerUi();
      const trErrorKey =
        snap.translationStage === "unsupported"
          ? "translationUnsupportedBrowser"
          : snap.translationStage === "failed"
            ? "translationRouteUnavailable"
            : undefined;
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "generating",
        progressText,
        generatedThroughMs: snap.generatedThroughMs,
        translatedThroughMs: snap.translatedThroughMs,
        completedDurationMs: snap.completedAudioDurationMs,
        totalDurationMs: snap.totalDurationMs,
        completedUnits: snap.completedChunks,
        totalUnits: snap.totalChunks,
        failedUnits: snap.failedSttChunkIndices.length,
        hasGaps:
          snap.completedChunks < snap.totalChunks ||
          snap.failedSttChunkIndices.length > 0,
        filename: generatedFilename,
        ...(snap.outputLanguage
          ? { detectedSourceLanguage: snap.outputLanguage }
          : {}),
        ...(snap.originalTrack ? { recognizedTrack: snap.originalTrack } : {}),
        ...(snap.translatedTrack
          ? { translatedTrack: snap.translatedTrack }
          : {}),
        ...(snap.routeKind ? { translationRouteKind: snap.routeKind } : {}),
        ...(snap.pendingTranslationPlan?.kind === "direct" ||
        snap.pendingTranslationPlan?.kind === "pivot-en"
          ? { pendingRouteKind: snap.pendingTranslationPlan.kind }
          : {}),
        translationStage: snap.translationStage,
        ...(trErrorKey ? { translationErrorKey: trErrorKey } : {}),
        translationFailedIds: snap.failedTranslationCueIds,
      });
    };

    const result = await runProgressiveWindowedSubtitleJob(windowedSource, {
      jobId: cmd.jobId,
      mode: cmd.withTranslation ? "generate-and-translate" : "generate-only",
      sourceLanguage: sttLang,
      targetLanguage: cmd.targetLanguage,
      resolveTargetLanguage: (sourceLanguage) =>
        resolveTargetLanguageForJob(cmd, sourceLanguage),
      allowTranslationDownload: cmd.allowTranslationDownload,
      ...(cmd.priorityStartMs !== undefined
        ? { priorityStartMs: cmd.priorityStartMs }
        : {}),
      getPriorityStartMs: () =>
        livePlayheadByTab.get(cmd.tabId) ?? cmd.priorityStartMs,
      ...(resumePartial && resumePartial.recognizedTrack.timing === "timed"
        ? {
            initialCues: resumePartial.recognizedTrack.cues,
            skipChunkIndices: new Set(resumePartial.completedChunkIndices),
            ...(initialTranslations ? { initialTranslations } : {}),
          }
        : {}),
      signal: controller.signal,
      onSnapshot: pushProgressiveSnap,
    });

    if (!isCurrent()) return;

    if (!result.ok) {
      const errorKey =
        result.status === "language_required"
          ? "sttLanguageRequired"
          : result.status === "empty"
            ? "sttNoSpeech"
            : result.status === "unavailable"
              ? "sttUnavailable"
              : result.status === "cancelled"
                ? undefined
                : "sttFailed";
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: result.status === "cancelled" ? "cancelled" : "error",
        errorCode: result.errorCode,
        ...(errorKey ? { errorKey } : {}),
      });
      finishCleanup();
      return;
    }

    const cacheIdentity: GeneratedCacheIdentity | undefined = fingerprint
      ? {
          sourceType: sourceMeta.sourceType,
          ...(sourceMeta.pageOrigin
            ? { pageOrigin: sourceMeta.pageOrigin }
            : {}),
          sourceAudioId: sourceMeta.id,
          audioFingerprint: fingerprint,
          timelineOffsetMs: sourceMeta.timelineOffsetMs,
          durationMs: sourceMeta.durationMs,
          engineId: result.track.generated?.engineId ?? "whisper-base-q8",
          modelRevision: WHISPER_BASE_Q8_REVISION,
          requestedLanguage: result.requestedLanguage,
          outputLanguage: result.outputLanguage,
        }
      : undefined;

    const finalTrErrorKey =
      result.translationStage === "unsupported"
        ? "translationUnsupportedBrowser"
        : result.translationStage === "failed"
          ? "translationRouteUnavailable"
          : undefined;

    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: result.cancelled ? "cancelled" : "completed",
      filename: generatedFilename,
      detectedSourceLanguage: result.outputLanguage,
      recognizedTrack: result.track,
      ...(result.translatedTrack
        ? { translatedTrack: result.translatedTrack }
        : {}),
      ...(result.intermediateEnglishTrack
        ? { intermediateEnglishTrack: result.intermediateEnglishTrack }
        : {}),
      ...(result.routeKind ? { translationRouteKind: result.routeKind } : {}),
      ...(result.pendingTranslationPlan?.kind === "direct" ||
      result.pendingTranslationPlan?.kind === "pivot-en"
        ? { pendingRouteKind: result.pendingTranslationPlan.kind }
        : {}),
      translationStage: result.translationStage,
      ...(finalTrErrorKey ? { translationErrorKey: finalTrErrorKey } : {}),
      translationFailedIds: result.failedTranslationCueIds,
      generatedThroughMs: result.snapshot.generatedThroughMs,
      translatedThroughMs: result.snapshot.translatedThroughMs,
      completedDurationMs: result.snapshot.completedAudioDurationMs,
      totalDurationMs: result.snapshot.totalDurationMs,
      completedUnits: result.snapshot.completedChunks,
      totalUnits: result.snapshot.totalChunks,
      failedUnits: result.failedSttChunkIndices.length,
      hasGaps: result.isPartial,
      ...(cacheIdentity ? { cacheIdentity } : {}),
      completedChunkIndices: result.completedChunkIndices,
      failedChunkIndices: result.failedSttChunkIndices,
      isPartial: result.isPartial,
    });
    finishCleanup();
  } catch (error) {
    if (isCurrent()) {
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: error instanceof Error ? error.message : "stt_failed",
        errorKey: mapKnownErrorKey(error, "sttFailed"),
      });
    }
    finishCleanup();
  }
}

async function runGenerationTask(cmd: StartGenerationCommand) {
  cancelOtherHeavyTasks(cmd.tabId);
  cancelTask(cmd.tabId);
  const controller = new AbortController();
  const task: ActiveRunnerTask = {
    tabId: cmd.tabId,
    tabRevision: cmd.tabRevision,
    jobId: cmd.jobId,
    playerId: cmd.playerId,
    controller,
    label: cmd.resource.name,
    statusText: msg("generatingSubtitles"),
  };
  activeTasks.set(cmd.tabId, task);
  renderRunnerUi();
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  await executeGenerationInsideTask(task, cmd);
}

async function executeTranslationInsideTask(
  task: ActiveRunnerTask,
  cmd: StartTranslationCommand,
  extra?: {
    recognizedTrackOverride?: SubtitleTrack;
    filenameOverride?: string;
    resolvedPlan?: TranslationRoutePlan;
    resolvedSourceOverride?: string;
  },
) {
  const { controller } = task;
  const isCurrent = () =>
    activeTasks.get(cmd.tabId)?.jobId === cmd.jobId &&
    !controller.signal.aborted;

  const finishCleanup = () => {
    if (activeTasks.get(cmd.tabId)?.jobId === cmd.jobId) {
      activeTasks.delete(cmd.tabId);
    }
    renderRunnerUi();
    scheduleIdleCloseCheck();
  };

  try {
    let resolvedSource =
      extra?.resolvedSourceOverride ||
      cmd.sourceLanguage ||
      cmd.detectedSourceLanguage ||
      cmd.sourceTrack.language ||
      "";

    if (!resolvedSource) {
      task.statusText = msg("detectingLanguage");
      renderRunnerUi();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "detecting_language",
        progressText: msg("detectingLanguage"),
      });
      const detected = await detectSubtitleLanguage(cmd.sourceTrack.plainText, {
        signal: controller.signal,
      });
      if (!isCurrent()) return;
      if (!detected) {
        sendUpdate({
          tabId: cmd.tabId,
          tabRevision: cmd.tabRevision,
          jobId: cmd.jobId,
          playerId: cmd.playerId,
          status: "error",
          errorCode: "language_undetermined",
          errorKey: "languageUndetermined",
        });
        finishCleanup();
        return;
      }
      resolvedSource = detected;
    }

    const resolvedTarget = await resolveTargetLanguageForJob(
      cmd,
      resolvedSource,
    );
    if (!isCurrent()) return;

    if (areSameTranslationLanguage(resolvedSource, resolvedTarget)) {
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: "same_language",
        errorKey: "translationRouteSameLanguage",
      });
      finishCleanup();
      return;
    }

    const plan =
      extra?.resolvedPlan ??
      (await resolveTranslationRoute({
        sourceLanguage: resolvedSource,
        targetLanguage: resolvedTarget,
      }));
    if (!isCurrent()) return;

    if (plan.kind !== "direct" && plan.kind !== "pivot-en") {
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: plan.errorCode ?? plan.state,
        errorKey:
          plan.state === "unsupported"
            ? "translationUnsupportedBrowser"
            : "translationRouteUnavailable",
      });
      finishCleanup();
      return;
    }

    const needsConsent =
      plan.requiresDownload &&
      (!cmd.allowTranslationDownload || !navigator.userActivation?.isActive);

    if (needsConsent) {
      const pairLabel = `${formatTranslationLanguageLabel(resolvedSource)} → ${formatTranslationLanguageLabel(resolvedTarget)}`;
      task.pendingConsent = {
        kind: "translation",
        promptText: msg(
          plan.kind === "pivot-en"
            ? "translationConsentPivotPrompt"
            : "translationConsentPrompt",
        ),
        buttonText: msg("translationDownloadAndRun"),
        onConfirm: () => {
          task.pendingConsent = undefined;
          renderRunnerUi();
          // Runs synchronously inside this click event so Chrome grants genuine user activation.
          void executeTranslationInsideTask(
            task,
            {
              ...cmd,
              targetLanguage: resolvedTarget,
              allowTranslationDownload: true,
            },
            {
              ...extra,
              resolvedPlan: plan,
              resolvedSourceOverride: resolvedSource,
            },
          );
        },
        onCancel: () => cancelTask(cmd.tabId, cmd.jobId),
      };
      task.statusText = pairLabel;
      renderRunnerUi();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "needs_translation_consent",
        detectedSourceLanguage: resolvedSource,
        pendingRouteKind: plan.kind,
      });
      return;
    }

    task.statusText = msg("translatingSubtitles");
    renderRunnerUi();
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: "translating",
      detectedSourceLanguage: resolvedSource,
      progressText: msg("translatingSubtitles"),
    });

    const result = await translateSubtitleTrack(
      cmd.sourceTrack,
      { sourceLanguage: resolvedSource, targetLanguage: resolvedTarget },
      {
        signal: controller.signal,
        routePlan: plan,
        allowDownload: cmd.allowTranslationDownload,
        sessionPool: translatorPool,
        contextAwareBatching: true,
        ...(cmd.priorityStartMs !== undefined
          ? { priorityStartMs: cmd.priorityStartMs }
          : {}),
        getPriorityStartMs: () =>
          livePlayheadByTab.get(cmd.tabId) ?? cmd.priorityStartMs,
        batchSize: 6,
        throttleMs: 220,
        onStateChange: (status) => {
          if (!isCurrent()) return;
          if (status.state === "downloading") {
            const downloadPercent =
              status.progress !== undefined
                ? Math.max(0, Math.min(100, Math.round(status.progress * 100)))
                : undefined;
            const pct =
              downloadPercent !== undefined ? ` · ${downloadPercent}%` : "";
            const progressText = `${msg("aiState_downloading")}${pct}`;
            task.statusText = progressText;
            renderRunnerUi();
            sendUpdate({
              tabId: cmd.tabId,
              tabRevision: cmd.tabRevision,
              jobId: cmd.jobId,
              playerId: cmd.playerId,
              status: "downloading_translation",
              detectedSourceLanguage: resolvedSource,
              progressText,
              ...(downloadPercent !== undefined ? { downloadPercent } : {}),
            });
          }
        },
        onIncrementalBatch: (batch) => {
          if (!isCurrent()) return;
          const pct =
            batch.total > 0
              ? Math.min(
                  batch.hasGaps ? 99 : 100,
                  Math.round((batch.completed / batch.total) * 100),
                )
              : 0;
          const progressText = `${msg("translatingSubtitles")} · ${batch.completed}/${batch.total} · ${pct}%`;
          task.statusText = progressText;
          renderRunnerUi();
          sendUpdate({
            tabId: cmd.tabId,
            tabRevision: cmd.tabRevision,
            jobId: cmd.jobId,
            playerId: cmd.playerId,
            status: "translating",
            detectedSourceLanguage: resolvedSource,
            progressText,
            completedUnits: batch.completed,
            totalUnits: batch.total,
            failedUnits: batch.failedCount,
            completedDurationMs: batch.translatedDurationMs,
            totalDurationMs: batch.totalDurationMs,
            hasGaps: batch.hasGaps,
            translationRouteKind: batch.routeKind,
            ...(batch.deltas.length > 0
              ? { translatedCueDeltas: batch.deltas }
              : {}),
          });
        },
      },
    );

    if (!isCurrent()) return;

    const totalCues =
      cmd.sourceTrack.timing === "timed" ? cmd.sourceTrack.cues.length : 1;
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: result.cancelled ? "cancelled" : "completed",
      detectedSourceLanguage: resolvedSource,
      ...(extra?.recognizedTrackOverride
        ? { recognizedTrack: extra.recognizedTrackOverride }
        : {}),
      ...(extra?.filenameOverride ? { filename: extra.filenameOverride } : {}),
      translatedTrack: result.track,
      ...(result.intermediateEnglishTrack
        ? { intermediateEnglishTrack: result.intermediateEnglishTrack }
        : {}),
      translationRouteKind: result.routeKind,
      translationFailedIds: result.failedIds,
      translationStage: result.cancelled
        ? "cancelled"
        : result.failedIds.length > 0
          ? "partially_completed"
          : "completed",
      completedUnits: Math.max(0, totalCues - result.failedIds.length),
      totalUnits: totalCues,
      failedUnits: result.failedIds.length,
      hasGaps: result.cancelled || result.failedIds.length > 0,
    });
    finishCleanup();
  } catch (error) {
    if (isCurrent()) {
      const errMsg = error instanceof Error ? error.message : "";
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: errMsg || "translation_failed",
        errorKey: mapKnownErrorKey(error, "translationFailed"),
      });
    }
    finishCleanup();
  }
}

async function runTranslationTask(cmd: StartTranslationCommand) {
  cancelOtherHeavyTasks(cmd.tabId);
  cancelTask(cmd.tabId);
  const controller = new AbortController();
  const task: ActiveRunnerTask = {
    tabId: cmd.tabId,
    tabRevision: cmd.tabRevision,
    jobId: cmd.jobId,
    playerId: cmd.playerId,
    controller,
    label: msg("translateSubtitles"),
    statusText: msg("translatingSubtitles"),
  };
  activeTasks.set(cmd.tabId, task);
  renderRunnerUi();
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  await executeTranslationInsideTask(task, cmd);
}

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse) => {
    if (
      sender.id !== chrome.runtime.id ||
      typeof message !== "object" ||
      !message
    ) {
      return;
    }
    const cmd = message as RunnerCommand;
    if (cmd.type === "RUNNER_PING") {
      sendResponse({ ok: true });
      return;
    }
    if (cmd.type === "RUNNER_START_GENERATION") {
      void runGenerationTask(cmd);
      sendResponse({ ok: true });
      return;
    }
    if (cmd.type === "RUNNER_START_TRANSLATION") {
      void runTranslationTask(cmd);
      sendResponse({ ok: true });
      return;
    }
    if (cmd.type === "RUNNER_CANCEL_JOB") {
      cancelTask(cmd.tabId, cmd.jobId);
      sendResponse({ ok: true });
      return;
    }
    if (cmd.type === "RUNNER_PLAYHEAD_SEEK") {
      livePlayheadByTab.set(cmd.tabId, cmd.timeMs);
      sendResponse({ ok: true });
      return;
    }
  },
);

window.addEventListener("pagehide", () => {
  for (const task of activeTasks.values()) {
    task.controller.abort();
  }
  activeTasks.clear();
  translatorPool.clear();
});

renderRunnerUi();
void chrome.runtime
  .sendMessage({ type: "RUNNER_READY" } satisfies RunnerRuntimeMessage)
  .catch(() => undefined);
