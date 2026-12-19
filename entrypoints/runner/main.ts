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
import type { LiveAudioState } from "../../lib/audio/live-window-source";
import { openRecordedMediaSource } from "../../lib/audio/recorded-media";
import { loadSegmentedVodWindowedSource } from "../../lib/audio/segmented-vod";
import { openTabAudioSource } from "../../lib/audio/tab-audio";
import {
  completedWindowRanges,
  type TimeRange,
  type WindowedAudioSource,
  windowsWithinRanges,
} from "../../lib/audio/windowed-decoder";
import { hasHostAccess } from "../../lib/permissions";
import { setBackgroundSpeed } from "../../lib/stt/background-speed";
import { getDefaultLocalSttEngine } from "../../lib/stt/engine";
import {
  computeTrackContentRevision,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  findResumableGeneratedRecord,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../../lib/stt/history";
import {
  describeGeneration,
  type JobActivity,
} from "../../lib/stt/job-progress";
import { WHISPER_AUTO_LANGUAGE } from "../../lib/stt/languages";
import {
  type ProgressiveJobControls,
  type ProgressiveJobSnapshot,
  type ProgressiveSubtitleJobResult,
  runProgressiveWindowedSubtitleJob,
} from "../../lib/stt/progressive-pipeline";
import { WHISPER_BASE_Q8_REVISION } from "../../lib/stt/whisper-model";
import { clearTimings, timed } from "../../lib/timing";
import {
  type FailureStage,
  failureStageFor,
} from "../../lib/video/audio-action";
import type { AudioEntry } from "../../types/audio";
import type {
  CancelledGeneration,
  RunnerRuntimeMessage,
  SubtitleTrack,
} from "../../types/subtitle";

type StartGenerationCommand = {
  type: "RUNNER_START_GENERATION";
  tabId: number;
  tabRevision: number;
  jobId: string;
  playerId: string | null;
  frameId?: number;
  resource: AudioEntry;
  sourceLanguage: string;
  targetLanguage: string;
  withTranslation: boolean;
  allowSttModelDownload: boolean;
  allowTranslationDownload: boolean;
  priorityStartMs?: number;
  existingGeneratedRecords: readonly GeneratedTranscriptRecord[];
  resumeRecordId?: string;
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

type ConfirmConsentCommand = {
  type: "RUNNER_CONFIRM_STT_CONSENT";
  tabId: number;
  jobId: string;
};

type PlayheadSeekCommand = {
  type: "RUNNER_PLAYHEAD_SEEK";
  tabId: number;
  timeMs: number;
};

type SetTranslationCommand = {
  type: "RUNNER_SET_TRANSLATION";
  tabId: number;
  jobId: string;
  /** `null` stops translating while recognition continues. */
  targetLanguage: string | null;
  allowTranslationDownload: boolean;
};

type RunnerCommand =
  | StartGenerationCommand
  | StartTranslationCommand
  | CancelJobCommand
  | ConfirmConsentCommand
  | PlayheadSeekCommand
  | SetTranslationCommand
  | { type: "RUNNER_PING" };

interface ActiveRunnerTask {
  readonly tabId: number;
  readonly tabRevision: number;
  readonly jobId: string;
  readonly playerId: string | null;
  readonly controller: AbortController;
  label: string;
  statusText: string;
  /** Present while speech recognition runs; changes translation in place. */
  setTranslation?: ProgressiveJobControls["setTranslationTarget"] | undefined;
  /** Resolves with the finished cues once a cancelled recognition run stops. */
  partialResult?: Promise<CancelledGeneration | null>;
  /** Stage reached so far, reported if the job fails. */
  stage?: FailureStage;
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

function reportConsentAnswered(tabId: number) {
  void chrome.runtime
    .sendMessage({
      type: "RUNNER_CONSENT_ANSWERED",
      tabId,
    } satisfies RunnerRuntimeMessage)
    .catch(() => undefined);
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
  const failedStage =
    payload.status === "error"
      ? failureStageFor(
          payload.errorKey,
          activeTasks.get(payload.tabId)?.jobId === payload.jobId
            ? activeTasks.get(payload.tabId)?.stage
            : undefined,
        )
      : undefined;
  void chrome.runtime
    .sendMessage({
      type: "RUNNER_JOB_UPDATE",
      ...payload,
      ...(failedStage ? { failedStage } : {}),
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

let renderedCards = "";
const statusElements = new Map<string, HTMLElement>();

function renderRunnerUi() {
  setBackgroundSpeed(activeTasks.size > 0);
  // Progress arrives several times a second. Rebuild only when the cards change
  // so a button is never replaced in the middle of a click.
  const cards = JSON.stringify(
    [...activeTasks.values()].map((task) => [
      task.jobId,
      task.label,
      task.pendingConsent?.promptText,
    ]),
  );
  for (const task of activeTasks.values()) {
    const status = statusElements.get(task.jobId);
    if (status) status.textContent = task.statusText;
  }
  if (cards === renderedCards) return;
  renderedCards = cards;
  statusElements.clear();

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
    statusElements.set(task.jobId, meta);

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
        reportConsentAnswered(task.tabId);
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.textContent = msg("cancelAi");
      cancelBtn.addEventListener("click", () => {
        consent.onCancel();
        reportConsentAnswered(task.tabId);
      });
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
    "listenNeedsClick",
    "listenFailed",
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

const SNAPSHOT_INTERVAL_MS = 250;

const ACTIVITY_LABELS: Readonly<Record<JobActivity, string>> = {
  waiting_audio: "activityWaiting",
  initializing: "activityStarting",
  detecting: "detectingLanguage",
  recognizing: "activityRecognizing",
  downloading_translation: "activityTranslationModel",
  translating: "activityTranslating",
  finalizing: "activityFinishing",
};

/** One short line: what the job is doing, and how far it is. */
function activityText(
  activity: JobActivity,
  snap: ProgressiveJobSnapshot | null,
  heardMs: number | null,
): string {
  const label = msg(ACTIVITY_LABELS[activity]);
  if (!snap) return label;
  if (activity === "translating") {
    return `${label} · ${snap.completedTranslatedCues} / ${snap.completedOriginalCues}`;
  }
  if (activity !== "recognizing") return label;
  return `${heardMs === null ? label : msg("listeningToTab")} · ${formatDuration(heardMs ?? snap.completedAudioDurationMs)} / ${formatDuration(snap.totalDurationMs)}`;
}

async function executeGenerationInsideTask(
  task: ActiveRunnerTask,
  cmd: StartGenerationCommand,
) {
  const { controller } = task;
  let reportListening: (() => void) | undefined;
  let windowedSource: WindowedAudioSource | null = null;
  const isCurrent = () =>
    activeTasks.get(cmd.tabId)?.jobId === cmd.jobId &&
    !controller.signal.aborted;
  // Ends one listening attempt without ending the job.
  const attempt = new AbortController();
  const endAttempt = () => attempt.abort();
  controller.signal.addEventListener("abort", endAttempt, { once: true });
  let snapTimer: number | undefined;

  const finishCleanup = () => {
    window.clearTimeout(snapTimer);
    windowedSource?.releaseAll();
    windowedSource = null;
    if (activeTasks.get(cmd.tabId)?.jobId === cmd.jobId) {
      activeTasks.delete(cmd.tabId);
    }
    renderRunnerUi();
    scheduleIdleCloseCheck();
  };

  try {
    task.stage = "model";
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
      const { downloadModel } = engine;
      const downloaded = await timed("model-download", () =>
        downloadModel({
          signal: controller.signal,
          onStateChange: (nextCap) => {
            if (!isCurrent()) return;
            if (nextCap.state === "downloading") {
              const downloadPercent = Math.max(
                0,
                Math.min(99, Math.floor((nextCap.progress ?? 0) * 100)),
              );
              const toMb = (bytes = 0) => Math.round(bytes / (1024 * 1024));
              const progressText =
                nextCap.downloadStage === "verifying"
                  ? msg("activityVerifying")
                  : `${msg("aiState_downloading")} · ${toMb(nextCap.loadedBytes)} / ${toMb(nextCap.modelSizeBytes)} MB`;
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
        }),
      );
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
    task.stage = "acquisition";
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
    let heardState: LiveAudioState = "waiting";
    let restartForLongerMedia = false;
    const playheadMs = Math.max(
      0,
      (livePlayheadByTab.get(cmd.tabId) ?? cmd.priorityStartMs ?? 0) -
        (cmd.resource.timelineOffsetMs ?? 0),
    );
    let coverEarlier: ((ranges: readonly TimeRange[]) => void) | undefined;
    if (cmd.resource.kind === "tab-audio") {
      if (!cmd.playerId) throw new Error("audioUnavailable");
      const playerId = cmd.playerId;
      const opened = await timed("open-media", () =>
        openTabAudioSource({
          tabId: cmd.tabId,
          frameId: cmd.frameId ?? 0,
          playerId,
          jobId: cmd.jobId,
          name: cmd.resource.name,
          ...(cmd.resource.pageOrigin
            ? { pageOrigin: cmd.resource.pageOrigin }
            : {}),
          signal: attempt.signal,
          onState: (state) => {
            heardState = state;
            reportListening?.();
          },
          onLongerMedia: () => {
            restartForLongerMedia = true;
            endAttempt();
          },
        }),
      );
      windowedSource = opened.source;
      coverEarlier = opened.source.cover;
      fingerprint = opened.fingerprint;
    } else if (
      cmd.resource.kind === "hls-manifest" ||
      cmd.resource.kind === "dash-manifest"
    ) {
      const kind = cmd.resource.kind;
      const opened = await timed("open-media", () =>
        loadSegmentedVodWindowedSource(cmd.resource.url, kind, baseAudioMeta, {
          signal: controller.signal,
          authorizeUrl: hasHostAccess,
          playheadMs,
        }),
      );
      windowedSource = opened.source;
      fingerprint = opened.fingerprint;
    } else {
      const opened = await timed("open-media", () =>
        openRecordedMediaSource(cmd.resource.url, baseAudioMeta, {
          signal: controller.signal,
          authorizeUrl: hasHostAccess,
          playheadMs,
        }),
      );
      windowedSource = opened.source;
      fingerprint = opened.fingerprint;
    }
    if (!isCurrent()) {
      finishCleanup();
      return;
    }

    task.stage = "recognition";
    const { meta: sourceMeta, windows: mediaWindows, live } = windowedSource;
    const cacheQuery = {
      sourceType: sourceMeta.sourceType,
      pageOrigin: sourceMeta.pageOrigin,
      durationMs: sourceMeta.durationMs,
      timelineOffsetMs: sourceMeta.timelineOffsetMs,
      modelRevision: WHISPER_BASE_Q8_REVISION,
      requestedLanguage: sttLang,
    };
    const cachedMatch =
      findMatchingGeneratedCache(cmd.existingGeneratedRecords, {
        ...cacheQuery,
        audioFingerprint: fingerprint,
      }) ??
      findResumableGeneratedRecord(
        cmd.existingGeneratedRecords,
        cmd.resumeRecordId,
        cacheQuery,
      );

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

    const finishedWindows = windowsWithinRanges(
      mediaWindows,
      cachedMatch?.completedRanges ?? [],
    );
    const resumePartial =
      cachedMatch?.status === "partial" &&
      cachedMatch.recognizedTrack.timing === "timed" &&
      (live ? cachedMatch.completedRanges : finishedWindows)?.length
        ? cachedMatch
        : null;
    const earlierRanges = live ? (resumePartial?.completedRanges ?? []) : [];
    coverEarlier?.(earlierRanges);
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
    // Cues of any window that will be recognized again would appear twice.
    const initialCues =
      resumePartial?.recognizedTrack.timing === "timed"
        ? resumePartial.recognizedTrack.cues.filter(
            (cue) =>
              live ||
              finishedWindows.some((window) => {
                const atMs = cue.startMs - sourceMeta.timelineOffsetMs;
                return (
                  atMs >= window.sourceStartMs && atMs < window.sourceEndMs
                );
              }),
          )
        : [];
    const initialCueIds = new Set(initialCues.map((cue) => cue.id));
    const initialTranslations =
      cachedPartialTr?.translatedTrack.timing === "timed"
        ? new Map(
            cachedPartialTr.translatedTrack.cues
              .filter((c) => initialCueIds.has(c.id) && c.text.trim())
              .map((c) => [c.id, c.text]),
          )
        : undefined;

    let targetLanguage = cmd.targetLanguage;
    const offerTranslationDownload = (snap: ProgressiveJobSnapshot) => {
      const needed = snap.translationStage === "download_required";
      if (needed === (task.pendingConsent?.kind === "translation")) return;
      if (!needed) {
        task.pendingConsent = undefined;
        return;
      }
      const dismiss = () => {
        task.pendingConsent = undefined;
        renderRunnerUi();
      };
      task.pendingConsent = {
        kind: "translation",
        promptText: msg(
          snap.pendingTranslationPlan?.kind === "pivot-en"
            ? "translationConsentPivotPrompt"
            : "translationConsentPrompt",
        ),
        buttonText: msg("translationDownloadAndRun"),
        onConfirm: () => {
          dismiss();
          // Runs inside the click, so Chrome allows the model download.
          task.setTranslation?.(targetLanguage, true);
        },
        onCancel: dismiss,
      };
    };

    // A live job can only go on while the video plays with its sound on.
    const noticeFor = () =>
      live
        ? {
            noticeKey:
              heardState === "muted"
                ? "listenMuted"
                : heardState === "waiting"
                  ? "listenWaiting"
                  : null,
          }
        : {};
    let lastSnapSentAt = 0;
    let lastSnap: ProgressiveJobSnapshot | null = null;
    let lastReportedTrStage: ProgressiveJobSnapshot["translationStage"] | "" =
      "";
    let shownPercent = 0;
    const progress = () => {
      const { activity, percent } = describeGeneration(
        lastSnap,
        live ? heardState : null,
      );
      // New cues raise the amount to translate; the bar must not run back.
      if (percent !== null) shownPercent = Math.max(shownPercent, percent);
      task.statusText = activityText(
        activity,
        lastSnap,
        live ? live.coveredMs() : null,
      );
      renderRunnerUi();
      return {
        progressText: task.statusText,
        percent: percent === null ? null : shownPercent,
        ...noticeFor(),
      };
    };
    const reportProgress = () => {
      if (!isCurrent()) return;
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "generating",
        ...progress(),
        ...(lastReportedTrStage
          ? { translationStage: lastReportedTrStage }
          : {}),
      });
    };
    if (live) reportListening = reportProgress;
    reportProgress();

    const pushProgressiveSnap = (snap: ProgressiveJobSnapshot) => {
      if (!isCurrent()) return;
      window.clearTimeout(snapTimer);
      const nowMs = Date.now();
      const stageChanged = snap.translationStage !== lastReportedTrStage;
      const isImmediate =
        stageChanged ||
        snap.completedOriginalCues === 1 ||
        snap.completedTranslatedCues === 1 ||
        snap.recognitionDone !== (lastSnap?.recognitionDone ?? false) ||
        snap.phase === "completed" ||
        snap.phase === "cancelled" ||
        snap.phase === "failed";
      // Throttle routine snapshots to avoid IPC/storage storms. The newest one
      // is delayed, never dropped: it may be the last.
      const waitMs = lastSnapSentAt + SNAPSHOT_INTERVAL_MS - nowMs;
      if (!isImmediate && waitMs > 0) {
        snapTimer = window.setTimeout(() => pushProgressiveSnap(snap), waitMs);
        return;
      }
      lastSnapSentAt = nowMs;
      lastSnap = snap;
      lastReportedTrStage = snap.translationStage;
      if (stageChanged) offerTranslationDownload(snap);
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
        ...progress(),
        generatedThroughMs: snap.generatedThroughMs,
        translatedThroughMs: snap.translatedThroughMs,
        completedDurationMs: snap.completedAudioDurationMs,
        totalDurationMs: snap.totalDurationMs,
        // Pieces of a live job are not known ahead; its duration is.
        ...(live
          ? {}
          : {
              completedUnits: snap.completedChunks,
              totalUnits: snap.totalChunks,
            }),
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
          : snap.translationStage === "skipped_same_language"
            ? { translatedTrack: null }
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

    const cacheIdentityFor = (
      result: Extract<ProgressiveSubtitleJobResult, { ok: true }>,
    ): GeneratedCacheIdentity | undefined =>
      fingerprint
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
            requestedLanguage: sttLang,
            outputLanguage: result.outputLanguage,
          }
        : undefined;

    let settlePartial: (value: CancelledGeneration | null) => void = () =>
      undefined;
    task.partialResult = new Promise((resolve) => {
      settlePartial = resolve;
    });
    const result = await runProgressiveWindowedSubtitleJob(windowedSource, {
      jobId: cmd.jobId,
      mode: cmd.withTranslation ? "generate-and-translate" : "generate-only",
      // A resumed job already knows its language, so nothing is heard twice.
      sourceLanguage: resumePartial?.recognizedTrack.language || sttLang,
      targetLanguage: cmd.targetLanguage,
      resolveTargetLanguage: async (sourceLanguage) => {
        targetLanguage = await resolveTargetLanguageForJob(cmd, sourceLanguage);
        return targetLanguage;
      },
      onControls: (controls) => {
        task.setTranslation = (target, allowDownload) => {
          if (target !== null) targetLanguage = target;
          controls.setTranslationTarget(target, allowDownload);
        };
      },
      allowTranslationDownload: cmd.allowTranslationDownload,
      ...(cmd.priorityStartMs !== undefined
        ? { priorityStartMs: cmd.priorityStartMs }
        : {}),
      getPriorityStartMs: () =>
        livePlayheadByTab.get(cmd.tabId) ?? cmd.priorityStartMs,
      ...(resumePartial
        ? {
            initialCues,
            skipChunkIndices: new Set(finishedWindows.map((w) => w.index)),
            ...(initialTranslations ? { initialTranslations } : {}),
          }
        : {}),
      signal: attempt.signal,
      onSnapshot: pushProgressiveSnap,
    });

    if (restartForLongerMedia && isCurrent()) {
      settlePartial(null);
      // What was heard so far was an advert: start over with the real video.
      await executeGenerationInsideTask(task, cmd);
      return;
    }

    if (!isCurrent()) {
      const cancelledIdentity = result.ok
        ? cacheIdentityFor(result)
        : undefined;
      settlePartial(
        result.ok
          ? {
              recognizedTrack: result.track,
              filename: generatedFilename,
              ...(cancelledIdentity
                ? { cacheIdentity: cancelledIdentity }
                : {}),
              generatedThroughMs: result.snapshot.generatedThroughMs,
              completedRanges: completedWindowRanges(
                mediaWindows,
                result.completedChunkIndices,
                earlierRanges,
              ),
              failedChunkIndices: result.failedSttChunkIndices,
              ...(resumePartial ? { continuesId: resumePartial.id } : {}),
              ...(result.translatedTrack?.plainText && result.routeKind
                ? {
                    translation: {
                      sourceTrackRevision: computeTrackContentRevision(
                        result.track,
                      ),
                      sourceLanguage: result.outputLanguage,
                      targetLanguage: result.translatedTrack.language ?? "",
                      routeKind: result.routeKind,
                      status: "partial" as const,
                      coveredThroughMs: result.snapshot.translatedThroughMs,
                      failedIds: [...result.failedTranslationCueIds],
                      translatedTrack: result.translatedTrack,
                      ...(result.intermediateEnglishTrack
                        ? {
                            intermediateEnglishTrack:
                              result.intermediateEnglishTrack,
                          }
                        : {}),
                      updatedAt: Date.now(),
                    },
                  }
                : {}),
            }
          : null,
      );
      return;
    }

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
                : mapKnownErrorKey(new Error(result.errorCode), "sttFailed");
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

    const cacheIdentity = cacheIdentityFor(result);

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
      ...(resumePartial ? { continuesId: resumePartial.id } : {}),
      completedRanges: completedWindowRanges(
        mediaWindows,
        result.completedChunkIndices,
        earlierRanges,
      ),
      failedChunkIndices: result.failedSttChunkIndices,
      isPartial: result.isPartial,
    });
    finishCleanup();
  } catch (error) {
    task.partialResult = Promise.resolve(null);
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
  clearTimings();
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
      void chrome.tabs
        .getCurrent()
        .then((tab) => sendResponse({ ok: true, tabId: tab?.id }));
      return true;
    }
    if (cmd.type === "RUNNER_SET_TRANSLATION") {
      const task = activeTasks.get(cmd.tabId);
      if (task?.jobId === cmd.jobId) {
        task.setTranslation?.(cmd.targetLanguage, cmd.allowTranslationDownload);
      }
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
      const task = activeTasks.get(cmd.tabId);
      const cancels = task && (!cmd.jobId || cmd.jobId === task.jobId);
      cancelTask(cmd.tabId, cmd.jobId);
      if (!cancels || !task.partialResult) {
        sendResponse({ ok: true });
        return;
      }
      void Promise.race([
        task.partialResult,
        new Promise<null>((resolve) =>
          window.setTimeout(() => resolve(null), 4_000),
        ),
      ]).then((partial) => sendResponse({ ok: true, partial }));
      return true;
    }
    if (cmd.type === "RUNNER_CONFIRM_STT_CONSENT") {
      // The same job goes on, so a tab being listened to stays authorized.
      const task = activeTasks.get(cmd.tabId);
      const consent = task?.jobId === cmd.jobId ? task.pendingConsent : null;
      if (consent?.kind === "stt") consent.onConfirm();
      sendResponse({ ok: consent?.kind === "stt" });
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
