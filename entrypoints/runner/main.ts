import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
} from "../../lib/ai/languages";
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
import { getDefaultLocalSttEngine } from "../../lib/stt/engine";
import {
  computeAudioFingerprint,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../../lib/stt/history";
import { WHISPER_AUTO_LANGUAGE } from "../../lib/stt/languages";
import {
  type ProgressiveJobSnapshot,
  runProgressiveSubtitleJob,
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
};

type CancelJobCommand = {
  type: "RUNNER_CANCEL_JOB";
  tabId: number;
  jobId?: string;
};

type RunnerCommand =
  | StartGenerationCommand
  | StartTranslationCommand
  | CancelJobCommand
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
let idleCloseTimer: number | null = null;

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

function scheduleIdleCloseCheck() {
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  if (activeTasks.size > 0) return;
  idleCloseTimer = window.setTimeout(() => {
    if (activeTasks.size === 0) {
      window.close();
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
  const isCurrent = () =>
    activeTasks.get(cmd.tabId)?.jobId === cmd.jobId &&
    !controller.signal.aborted;

  const finishCleanup = () => {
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
            const progressText = `${msg("aiState_downloading")} ${Math.round((nextCap.progress ?? 0) * 100)}%`;
            task.statusText = progressText;
            renderRunnerUi();
            sendUpdate({
              tabId: cmd.tabId,
              tabRevision: cmd.tabRevision,
              jobId: cmd.jobId,
              playerId: cmd.playerId,
              status: "downloading_stt",
              progressText,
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

    const fetched = await fetchAudioResource(
      cmd.resource.url,
      controller.signal,
    );
    if (!isCurrent()) return;

    extracted = await extractAudioFromBuffer(
      fetched.buffer,
      {
        id: cmd.resource.id,
        sourceType: "detected-resource",
        name: cmd.resource.name,
        format: cmd.resource.format,
        kind: cmd.resource.kind,
        ...(cmd.resource.pageOrigin
          ? { pageOrigin: cmd.resource.pageOrigin }
          : {}),
        timelineOffsetMs: cmd.resource.timelineOffsetMs,
      },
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
    if (!isCurrent()) return;

    const fingerprint = computeAudioFingerprint(extracted);
    const cachedMatch = fingerprint
      ? findMatchingGeneratedCache(cmd.existingGeneratedRecords, {
          sourceType: extracted.sourceType,
          pageOrigin: extracted.pageOrigin,
          audioFingerprint: fingerprint,
          durationMs: extracted.durationMs,
          timelineOffsetMs: extracted.timelineOffsetMs,
          modelRevision: WHISPER_BASE_Q8_REVISION,
          requestedLanguage: sttLang,
        })
      : null;

    const generatedFilename = `${extracted.name}.vtt`;

    // Warm session cache hit: skip STT completely and translate only if requested.
    if (cachedMatch && cachedMatch.status !== "partial") {
      const baseTrack = cachedMatch.editedTrack ?? cachedMatch.recognizedTrack;
      const detectedLang =
        baseTrack.language ?? cachedMatch.cacheIdentity?.outputLanguage ?? "";
      const cachedTr = cmd.withTranslation
        ? findMatchingCachedTranslation(
            cachedMatch,
            baseTrack,
            cmd.targetLanguage,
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
              }
            : {}),
        });
        finishCleanup();
        return;
      }
      // Translate the cached transcript without re-running Whisper STT.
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
          targetLanguage: cmd.targetLanguage,
          allowTranslationDownload: cmd.allowTranslationDownload,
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
    const cachedPartialTr = resumePartial
      ? findMatchingCachedTranslation(
          resumePartial,
          resumePartial.recognizedTrack,
          cmd.targetLanguage,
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

    const pushProgressiveSnap = (snap: ProgressiveJobSnapshot) => {
      if (!isCurrent()) return;
      const genText = `${msg("generatingSubtitles")} ${formatDuration(snap.generatedThroughMs)} / ${formatDuration(snap.totalDurationMs)}`;
      const progressText =
        snap.mode === "generate-and-translate" &&
        snap.completedTranslatedCues > 0
          ? `${genText} · ${snap.completedTranslatedCues}/${snap.completedOriginalCues}`
          : genText;
      task.statusText = progressText;
      renderRunnerUi();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "generating",
        progressText,
        generatedThroughMs: snap.generatedThroughMs,
        translatedThroughMs: snap.translatedThroughMs,
        totalDurationMs: snap.totalDurationMs,
        filename: generatedFilename,
        ...(snap.outputLanguage
          ? { detectedSourceLanguage: snap.outputLanguage }
          : {}),
        ...(snap.originalTrack ? { recognizedTrack: snap.originalTrack } : {}),
        ...(snap.translatedTrack
          ? { translatedTrack: snap.translatedTrack }
          : {}),
        ...(snap.routeKind ? { translationRouteKind: snap.routeKind } : {}),
        translationFailedIds: snap.failedTranslationCueIds,
      });
    };

    const result = await runProgressiveSubtitleJob(extracted, {
      jobId: cmd.jobId,
      mode: cmd.withTranslation ? "generate-and-translate" : "generate-only",
      sourceLanguage: sttLang,
      targetLanguage: cmd.targetLanguage,
      allowTranslationDownload: cmd.allowTranslationDownload,
      ...(cmd.priorityStartMs !== undefined
        ? { priorityStartMs: cmd.priorityStartMs }
        : {}),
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
          sourceType: extracted.sourceType,
          ...(extracted.pageOrigin ? { pageOrigin: extracted.pageOrigin } : {}),
          sourceAudioId: extracted.id,
          audioFingerprint: fingerprint,
          timelineOffsetMs: extracted.timelineOffsetMs,
          durationMs: extracted.durationMs,
          engineId: result.track.generated?.engineId ?? "whisper-base-q8",
          modelRevision: WHISPER_BASE_Q8_REVISION,
          requestedLanguage: result.requestedLanguage,
          outputLanguage: result.outputLanguage,
        }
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
      translationFailedIds: result.failedTranslationCueIds,
      generatedThroughMs: result.snapshot.generatedThroughMs,
      translatedThroughMs: result.snapshot.translatedThroughMs,
      totalDurationMs: result.snapshot.totalDurationMs,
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

    if (areSameTranslationLanguage(resolvedSource, cmd.targetLanguage)) {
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
        targetLanguage: cmd.targetLanguage,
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
      const pairLabel = `${formatTranslationLanguageLabel(resolvedSource)} → ${formatTranslationLanguageLabel(cmd.targetLanguage)}`;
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
            { ...cmd, allowTranslationDownload: true },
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
      { sourceLanguage: resolvedSource, targetLanguage: cmd.targetLanguage },
      {
        signal: controller.signal,
        routePlan: plan,
        allowDownload: cmd.allowTranslationDownload,
        onStateChange: (status) => {
          if (!isCurrent()) return;
          if (status.state === "downloading") {
            const pct =
              status.progress !== undefined
                ? ` ${Math.round(status.progress * 100)}%`
                : "";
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
            });
          }
        },
        onProgress: (done, total) => {
          if (!isCurrent()) return;
          const progressText = `${msg("translatingSubtitles")} ${done}/${total}`;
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
          });
        },
      },
    );

    if (!isCurrent()) return;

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
  },
);

window.addEventListener("pagehide", () => {
  for (const task of activeTasks.values()) {
    task.controller.abort();
  }
  activeTasks.clear();
});

renderRunnerUi();
void chrome.runtime
  .sendMessage({ type: "RUNNER_READY" } satisfies RunnerRuntimeMessage)
  .catch(() => undefined);
