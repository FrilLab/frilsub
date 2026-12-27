import type { AudioEntry } from "../../types/audio";
import type { LocalSttEngine } from "../../types/stt";
import type {
  CancelledGeneration,
  RunnerProgressText,
  RunnerRuntimeMessage,
  SubtitleTrack,
} from "../../types/subtitle";
import {
  areSameTranslationLanguage,
  formatTranslationLanguageLabel,
  normalizeTranslationLanguageTag,
  resolveSourceLanguage,
} from "../ai/languages";
import { TranslatorSessionPool } from "../ai/session-pool";
import { detectSubtitleLanguage } from "../ai/subtitle-language";
import { translateSubtitleTrack } from "../ai/translation-job";
import {
  prepareRouteTranslator,
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "../ai/translation-route";
import {
  askPopupForPreparation,
  awaitPreparedRoute,
  QUIET_START_MS,
  type TranslationPreparation,
} from "../ai/translation-wait";
import type { BroadcastEnd, LiveAudioState } from "../audio/live-window-source";
import { openPageBlobReader, type PageBlobPart } from "../audio/page-blob";
import {
  openRecordedMediaSource,
  readRecordedMedia,
} from "../audio/recorded-media";
import { loadSegmentedVodWindowedSource } from "../audio/segmented-vod";
import { openTabAudioSource } from "../audio/tab-audio";
import type { TimeRange, WindowedAudioSource } from "../audio/windowed-decoder";
import { NO_END } from "../audio/windowed-decoder";
import { diagnose } from "../diagnostics";
import { webOrigin } from "../permissions";
import { getDefaultLocalSttEngine } from "../stt/engine";
import {
  computeTrackContentRevision,
  findMatchingCachedTranslation,
  findMatchingGeneratedCache,
  findResumableGeneratedRecord,
  type GeneratedCacheIdentity,
  type GeneratedTranscriptRecord,
} from "../stt/history";
import {
  describeGeneration,
  formatDuration,
  type JobActivity,
} from "../stt/job-progress";
import { WHISPER_AUTO_LANGUAGE } from "../stt/languages";
import {
  type ProgressiveJobControls,
  type ProgressiveJobSnapshot,
  runProgressiveWindowedSubtitleJob,
} from "../stt/progressive-pipeline";
import { WHISPER_BASE_Q8_REVISION } from "../stt/whisper-model";
import { clearTimings, timed } from "../timing";
import { type FailureStage, failureStageFor } from "../video/audio-action";
import {
  isPlaybackAnchorMessage,
  type PlaybackAnchor,
  type PlaybackAnchorMessage,
  playbackPositionMs,
} from "../video/playback-clock";
import {
  RUNNER_PORT,
  type RunnerConsent,
  type RunnerHost,
  type RunnerTaskView,
} from "./host";

type StartGenerationCommand = {
  type: "RUNNER_START_GENERATION";
  tabId: number;
  tabRevision: number;
  jobId: string;
  playerId: string | null;
  playerMediaKey?: string;
  documentId?: string;
  frameId?: number;
  resource: AudioEntry;
  /** Identifies the media in the player. */
  mediaKey: string;
  playerDurationMs?: number;
  /** What the page requested, to tell which of several tracks it plays. */
  observedUrls?: readonly string[];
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
  frameId?: number;
  sourceTrack: SubtitleTrack;
  sourceLanguage: string;
  detectedSourceLanguage: string;
  targetLanguage: string;
  allowTranslationDownload: boolean;
  /** Cues translated earlier, by their ID. */
  initialTranslations?: Readonly<Record<string, string>>;
  priorityStartMs?: number;
};

type CancelJobCommand = {
  type: "RUNNER_CANCEL_JOB";
  tabId: number;
  jobId?: string;
};

type ConfirmConsentCommand = {
  type: "RUNNER_CONFIRM_STT_CONSENT" | "RUNNER_CONFIRM_TRANSLATION_CONSENT";
  tabId: number;
  jobId: string;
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
  | SetTranslationCommand
  | { type: "RUNNER_PING" };

interface ActiveRunnerTask extends RunnerTaskView {
  readonly tabRevision: number;
  readonly playerId: string | null;
  readonly controller: AbortController;
  status: RunnerProgressText;
  /** Last valid report of the player this job belongs to. */
  playback?: PlaybackAnchor | undefined;
  /** Length of the job's media once known, to tell it from an advert. */
  mediaMs?: number | undefined;
  readonly startMs: number;
  /** The viewer jumped; what is being read may not be needed next. */
  onJump?: (() => void) | undefined;
  /** Present while speech recognition runs; changes translation in place. */
  setTranslation?: ProgressiveJobControls["setTranslationTarget"] | undefined;
  /** Resolves with the finished cues once a cancelled recognition run stops. */
  partialResult?: Promise<CancelledGeneration | null>;
  /** Stage reached so far, reported if the job fails. */
  stage?: FailureStage;
  pendingConsent?: RunnerConsent | undefined;
}

let host: RunnerHost;
const activeTasks = new Map<number, ActiveRunnerTask>();
const translatorPool = new TranslatorSessionPool();
let idleCloseTimer: number | null = null;
const IDLE_CLOSE_MS = 4_000;
const RECONNECT_MS = 500;
/**
 * Ended jobs whose last report has not arrived yet. The service worker would
 * otherwise see the engine without the job first, and call the job lost.
 */
const unconfirmedEnds = new Set<string>();
const ENDED: readonly string[] = ["completed", "cancelled", "error"];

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

/** Asks the service worker, which holds the permissions. Only the origin is sent. */
async function authorizeUrl(url: string): Promise<boolean> {
  const origin = webOrigin(url);
  if (!origin) return false;
  const reply = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_CHECK_ACCESS",
      origin,
    } satisfies RunnerRuntimeMessage)
    .catch(() => null)) as { ok?: boolean } | null;
  return reply?.ok === true;
}

/** The playlists that the page of a player asked for so far. */
async function findBroadcastStreams(
  job: Pick<StartGenerationCommand, "tabId" | "tabRevision" | "jobId">,
): Promise<readonly string[]> {
  const reply = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_FIND_STREAMS",
      tabId: job.tabId,
      tabRevision: job.tabRevision,
      jobId: job.jobId,
    } satisfies RunnerRuntimeMessage)
    .catch(() => null)) as { streams?: readonly string[] } | null;
  return reply?.streams ?? [];
}

/**
 * Whether listening would not have been offered, had the page asked for its
 * encrypted stream before the click.
 */
async function isBroadcastRefused(
  job: Pick<StartGenerationCommand, "tabId" | "tabRevision" | "jobId">,
): Promise<boolean> {
  const reply = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_CHECK_PROTECTION",
      tabId: job.tabId,
      tabRevision: job.tabRevision,
      jobId: job.jobId,
    } satisfies RunnerRuntimeMessage)
    .catch(() => null)) as { refused?: boolean } | null;
  return reply?.refused === true;
}

/** The engine's own document has no `chrome.i18n`. */
async function detectInServiceWorker(sample: string): Promise<string | null> {
  const reply = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_DETECT_LANGUAGE",
      sample,
    } satisfies RunnerRuntimeMessage)
    .catch(() => null)) as { language?: string | null } | null;
  return reply?.language ?? null;
}

/** Only the page can read its own file, and only the service worker asks it. */
async function readPageBlob(
  job: { readonly tabId: number; readonly jobId: string },
  start: number,
  end: number,
): Promise<PageBlobPart | null> {
  const reply = (await chrome.runtime.sendMessage({
    type: "RUNNER_READ_PAGE_BLOB",
    tabId: job.tabId,
    jobId: job.jobId,
    start,
    end,
  } satisfies RunnerRuntimeMessage)) as { part?: PageBlobPart | null } | null;
  return reply?.part ?? null;
}

/** Has the page report the position of the job's player, or stop doing so. */
async function reportPlayback(
  job: {
    readonly tabId: number;
    readonly jobId: string;
    readonly playerId: string | null;
    readonly frameId?: number;
  },
  active: boolean,
): Promise<boolean> {
  if (!job.playerId) return false;
  const reply = (await chrome.runtime
    .sendMessage({
      type: "RUNNER_REPORT_PLAYBACK",
      tabId: job.tabId,
      frameId: job.frameId ?? 0,
      playerId: job.playerId,
      jobId: job.jobId,
      active,
    } satisfies RunnerRuntimeMessage)
    .catch(() => null)) as { ok?: boolean } | null;
  return reply?.ok === true;
}

/** The viewer's position in the job's media, newest report first. */
function playheadOf(task: ActiveRunnerTask): number {
  return task.playback
    ? playbackPositionMs(task.playback, Date.now())
    : task.startMs;
}

/** An advert in the same player says nothing about the job's media. */
function showsJobMedia(
  { mediaMs }: ActiveRunnerTask,
  { durationMs }: PlaybackAnchor,
): boolean {
  return (
    mediaMs === undefined ||
    (durationMs !== null &&
      Math.abs(durationMs - mediaMs) <= 1_500 + mediaMs * 0.005)
  );
}

function takePlaybackReport(
  { jobId, playerId, anchor }: PlaybackAnchorMessage,
  tabId: number | undefined,
) {
  const task = tabId === undefined ? undefined : activeTasks.get(tabId);
  if (!task || task.jobId !== jobId || task.playerId !== playerId) return;
  const last = task.playback;
  if (last && (anchor.at < last.at || anchor.epoch < last.epoch)) return;
  if (!showsJobMedia(task, anchor)) return;
  task.playback = anchor;
  if (last?.epoch === anchor.epoch) return;
  diagnose("playhead", () => ({
    playheadMs: Math.round(anchor.timeMs),
    epoch: anchor.epoch,
    playing: anchor.playing,
  }));
  task.onJump?.();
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
  const ended = ENDED.includes(payload.status);
  if (ended) unconfirmedEnds.add(payload.jobId);
  void chrome.runtime
    .sendMessage({
      type: "RUNNER_JOB_UPDATE",
      ...payload,
      ...(failedStage ? { failedStage } : {}),
    } satisfies RunnerRuntimeMessage)
    .catch(() => undefined)
    .then(() => {
      if (!ended) return;
      unconfirmedEnds.delete(payload.jobId);
      stayConnected();
      scheduleIdleCloseCheck();
    });
}

/** A translation model that this page is getting after a click in the panel. */
let ownPreparation: TranslationPreparation | null = null;

const translationPreparation = async () =>
  ownPreparation ?? (await askPopupForPreparation());

/**
 * Gets the translation model within the click that allowed the speech model,
 * so that nobody has to click again later. The job waits for it by itself, and
 * asks if this fails.
 */
async function prepareTranslationWithClick(
  sourceLanguage: string,
  targetLanguage: string,
  signal: AbortSignal,
): Promise<void> {
  if (ownPreparation || !navigator.userActivation?.isActive) return;
  const preparation: { progress?: number } = {};
  ownPreparation = preparation;
  try {
    const plan = await resolveTranslationRoute({
      sourceLanguage,
      targetLanguage,
    });
    if (!plan.requiresDownload) return;
    const prepared = await prepareRouteTranslator(plan, {
      signal,
      onStateChange: ({ progress }) => {
        if (progress !== undefined) preparation.progress = progress;
      },
    });
    if (prepared.ok) prepared.translator.destroy();
  } catch {
    // The job finds the model missing and asks for it.
  } finally {
    ownPreparation = null;
  }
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
  if (activeTasks.size + unconfirmedEnds.size > 0) return;
  idleCloseTimer = window.setTimeout(() => {
    if (activeTasks.size + unconfirmedEnds.size === 0) host.close();
  }, IDLE_CLOSE_MS);
}

let port: chrome.runtime.Port | null = null;

/** The service worker learns from a lost connection that the engine is gone. */
function stayConnected() {
  if (activeTasks.size + unconfirmedEnds.size === 0) {
    port?.disconnect();
    port = null;
    return;
  }
  if (port) return;
  port = chrome.runtime.connect({ name: RUNNER_PORT });
  port.onDisconnect.addListener(() => {
    // Chrome stopped the service worker; this starts it again.
    port = null;
    window.setTimeout(stayConnected, RECONNECT_MS);
  });
}

function showTasks() {
  stayConnected();
  host.render?.([...activeTasks.values()], (task) =>
    cancelTask(task.tabId, task.jobId),
  );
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
  showTasks();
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
    "audioDurationMismatch",
    "audioUnsupportedStream",
    "audioUnsupportedCodec",
    "audioTrackChoiceNeeded",
    "mediaNotAudio",
    "audioTooLarge",
    "audioTooLong",
    "audioEmpty",
    "audioCancelled",
    "audioDecoderUnavailable",
    "listenNeedsClick",
    "listenFailed",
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
  return known.includes(key) || /^http\d{3}$/.test(key) ? key : fallback;
}

const SNAPSHOT_INTERVAL_MS = 250;
/** A lost job costs at most this much work; each write holds the transcript. */
const CHECKPOINT_INTERVAL_MS = 10_000;
/** Subtitles this close to the playhead are shown without waiting. */
const SOON_MS = 5_000;

const ACTIVITY_LABELS: Readonly<Record<JobActivity, string>> = {
  waiting_audio: "activityPreparing",
  initializing: "activityPreparing",
  detecting: "activityPreparing",
  recognizing: "activityRecognizing",
  downloading_translation: "activityPreparing",
  translating: "activityTranslating",
  finalizing: "activityTranslating",
};

/** One short line: what the job is doing, and how far it is. */
function activityText(
  activity: JobActivity,
  snap: ProgressiveJobSnapshot | null,
  heardMs: number | null,
): RunnerProgressText {
  const key = ACTIVITY_LABELS[activity];
  if (!snap) return { key };
  if (activity === "translating") {
    return {
      key,
      detail: `${snap.completedTranslatedCues} / ${snap.completedOriginalCues}`,
    };
  }
  if (activity !== "recognizing") return { key };
  return {
    key: heardMs === null ? key : "listeningToTab",
    detail: [
      heardMs ?? snap.completedAudioDurationMs,
      ...(snap.totalDurationMs === NO_END ? [] : [snap.totalDurationMs]),
    ]
      .map(formatDuration)
      .join(" / "),
  };
}

async function executeGenerationInsideTask(
  task: ActiveRunnerTask,
  cmd: StartGenerationCommand,
) {
  const { controller } = task;
  let earlySession: ReturnType<LocalSttEngine["prepare"]> | null = null;
  let reportListening: (() => void) | undefined;
  let windowedSource: WindowedAudioSource | null = null;
  const isCurrent = () =>
    activeTasks.get(cmd.tabId)?.jobId === cmd.jobId &&
    !controller.signal.aborted;
  // Stops recognizing without counting as the user's cancellation.
  const attempt = new AbortController();
  const endAttempt = () => attempt.abort();
  /** What is heard turned out to be an encrypted stream. */
  let refused = false;
  controller.signal.addEventListener("abort", endAttempt, { once: true });
  let snapTimer: number | undefined;

  const finishCleanup = () => {
    window.clearTimeout(snapTimer);
    windowedSource?.releaseAll();
    windowedSource = null;
    task.onJump = undefined;
    void reportPlayback(cmd, false);
    void earlySession?.then(
      (early) => early.ok && early.session.destroy(),
      () => undefined,
    );
    earlySession = null;
    if (activeTasks.get(cmd.tabId)?.jobId === cmd.jobId) {
      activeTasks.delete(cmd.tabId);
    }
    showTasks();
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

    const loadModel = () =>
      timed("model-load", () =>
        engine.prepare({ language: sttLang, signal: attempt.signal }),
      );

    /** Downloads the speech model (or pauses for consent) when not yet cached. */
    const ensureSpeechModelReady = async (): Promise<
      "ready" | "paused" | "failed"
    > => {
      if (cap.state === "ready") return "ready";
      task.stage = "model";
      if (
        (cap.state === "downloadable" || cap.state === "failure") &&
        !cmd.allowSttModelDownload
      ) {
        const sizeMb = cap.modelSizeBytes
          ? `${Math.round(cap.modelSizeBytes / (1024 * 1024))} MB`
          : "76 MB";
        windowedSource?.releaseAll();
        windowedSource = null;
        task.pendingConsent = {
          kind: "stt",
          prompt: { key: "sttConsentPrompt", sub: sizeMb },
          buttonKey: "downloadAndGenerate",
          onConfirm: () => {
            task.pendingConsent = undefined;
            showTasks();
            if (cmd.withTranslation && cmd.sourceLanguage) {
              void prepareTranslationWithClick(
                cmd.sourceLanguage,
                cmd.targetLanguage,
                controller.signal,
              );
            }
            // Resume on the same active task & jobId without emitting cancelled.
            void executeGenerationInsideTask(task, {
              ...cmd,
              allowSttModelDownload: true,
            });
          },
          onCancel: () => cancelTask(cmd.tabId, cmd.jobId),
        };
        task.status = { detail: sizeMb };
        showTasks();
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
        return "paused";
      }

      if (engine.downloadModel) {
        task.status = { key: "activityPreparing" };
        showTasks();
        sendUpdate({
          tabId: cmd.tabId,
          tabRevision: cmd.tabRevision,
          jobId: cmd.jobId,
          playerId: cmd.playerId,
          status: "downloading_stt",
          progress: { key: "activityPreparing" },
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
                const progress: RunnerProgressText = {
                  key: "activityPreparing",
                  ...(nextCap.downloadStage === "verifying"
                    ? {}
                    : { detail: `${downloadPercent}%` }),
                };
                task.status = progress;
                showTasks();
                sendUpdate({
                  tabId: cmd.tabId,
                  tabRevision: cmd.tabRevision,
                  jobId: cmd.jobId,
                  playerId: cmd.playerId,
                  status: "downloading_stt",
                  progress,
                  downloadPercent,
                });
              }
            },
          }),
        );
        if (!isCurrent()) return "failed";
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
          return "failed";
        }
      }
      return "ready";
    };

    // Nothing is captured before the user agreed to the speech model. After
    // that, the capture comes first: Chrome's permission from the click lasts
    // only a few seconds, much less than the download.
    if (
      cmd.resource.kind === "tab-audio" &&
      cap.state !== "ready" &&
      !cmd.allowSttModelDownload
    ) {
      const ready = await ensureSpeechModelReady();
      if (ready !== "ready" || !isCurrent()) return;
    }

    // Preserve parallel model initialization when the speech model is ALREADY
    // locally installed and the source is validated/direct, while never
    // downloading a missing model before validating the audio source!
    if (
      cap.state === "ready" &&
      cmd.existingGeneratedRecords.every((it) => it.status === "partial")
    ) {
      earlySession = loadModel();
      earlySession.catch(() => undefined);
    }

    // Fetch, probe & validate authorized recorded media BEFORE downloading any
    // missing speech model or running expensive inference.
    task.stage = "acquisition";
    task.status = { key: "activityPreparing" };
    showTasks();
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: "extracting",
      progress: { key: "activityPreparing" },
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
    const expectedPlayerDurationMs =
      cmd.playerDurationMs !== undefined &&
      cmd.playerDurationMs !== NO_END &&
      Number.isFinite(cmd.playerDurationMs) &&
      cmd.playerDurationMs > 0
        ? cmd.playerDurationMs
        : undefined;

    let fingerprint: string | null = null;
    let heardState: LiveAudioState = "waiting";
    let otherVideo = false;
    let broadcastEnd: BroadcastEnd | undefined;
    // Listening starts its own reports, which its sound depends on.
    if (cmd.resource.kind !== "tab-audio") void reportPlayback(cmd, true);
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
          mediaKey: cmd.mediaKey,
          ...(cmd.playerDurationMs === undefined
            ? {}
            : { knownDurationMs: cmd.playerDurationMs }),
          name: cmd.resource.name,
          ...(cmd.resource.pageOrigin
            ? { pageOrigin: cmd.resource.pageOrigin }
            : {}),
          broadcast: {
            findStreams: () => findBroadcastStreams(cmd),
            onEncrypted: () => {
              void isBroadcastRefused(cmd).then((isRefused) => {
                if (!isRefused) return;
                refused = true;
                endAttempt();
              });
            },
            authorizeUrl,
            selection: { language: cmd.sourceLanguage },
          },
          signal: attempt.signal,
          onState: (state) => {
            heardState = state;
            reportListening?.();
          },
          onOtherVideo: () => {
            otherVideo = true;
            endAttempt();
          },
          onEndless: () => {
            task.mediaMs = undefined;
            reportListening?.();
          },
          onBroadcastEnd: (reason) => {
            broadcastEnd = reason;
          },
          getStreamId: () => host.getTabStreamId(cmd),
          reportPlayback: (active) => reportPlayback(cmd, active),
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
          authorizeUrl,
          ...(expectedPlayerDurationMs !== undefined
            ? { expectedPlayerDurationMs }
            : {}),
          selection: {
            language: cmd.sourceLanguage,
            observedUrls: cmd.observedUrls ?? [],
          },
        }),
      );
      windowedSource = opened.source;
      fingerprint = opened.fingerprint;
    } else if (cmd.resource.kind === "page-blob") {
      const opened = await timed("open-media", async () =>
        readRecordedMedia(
          await openPageBlobReader(
            (start, end) => readPageBlob(cmd, start, end),
            controller.signal,
          ),
          baseAudioMeta,
          {
            signal: controller.signal,
            sourceLanguage: cmd.sourceLanguage,
            ...(expectedPlayerDurationMs !== undefined
              ? { expectedPlayerDurationMs }
              : {}),
          },
        ),
      );
      windowedSource = opened.source;
      fingerprint = opened.fingerprint;
    } else {
      const opened = await timed("open-media", () =>
        openRecordedMediaSource(cmd.resource.url, baseAudioMeta, {
          signal: controller.signal,
          authorizeUrl,
          sourceLanguage: cmd.sourceLanguage,
          ...(expectedPlayerDurationMs !== undefined
            ? { expectedPlayerDurationMs }
            : {}),
        }),
      );
      windowedSource = opened.source;
      fingerprint = opened.fingerprint;
    }
    if (!isCurrent()) {
      finishCleanup();
      return;
    }

    const route = windowedSource;
    diagnose("route", () => ({
      kind: cmd.resource.kind,
      strategy: route.live ? "live-capture" : route.meta.decodingStrategy,
      playerId: cmd.playerId,
      durationMs: route.meta.durationMs,
      playheadMs: Math.round(playheadOf(task)),
    }));
    const { meta: sourceMeta, live } = windowedSource;
    const isEndless = () => sourceMeta.durationMs === NO_END;
    task.mediaMs = isEndless()
      ? undefined
      : sourceMeta.durationMs + sourceMeta.timelineOffsetMs;
    if (task.playback && !showsJobMedia(task, task.playback)) {
      task.playback = undefined;
    }
    const cacheQuery = {
      sourceType: sourceMeta.sourceType,
      pageOrigin: sourceMeta.pageOrigin,
      durationMs: sourceMeta.durationMs,
      timelineOffsetMs: sourceMeta.timelineOffsetMs,
      modelRevision: WHISPER_BASE_Q8_REVISION,
      requestedLanguage: sttLang,
      timingBasis: "media-time" as const,
    };
    const cachedMatch =
      findMatchingGeneratedCache(cmd.existingGeneratedRecords, {
        ...cacheQuery,
        audioFingerprint: fingerprint,
      }) ??
      findResumableGeneratedRecord(
        cmd.existingGeneratedRecords,
        cmd.resumeRecordId,
        {
          ...cacheQuery,
          playerId: cmd.playerId,
          ...(cmd.playerMediaKey ? { playerMediaKey: cmd.playerMediaKey } : {}),
          ...(cmd.frameId !== undefined ? { frameId: cmd.frameId } : {}),
          ...(cmd.documentId ? { documentId: cmd.documentId } : {}),
          allowMediaKeyQualityChange:
            cmd.resource.kind !== "page-blob" &&
            cmd.resource.kind !== "tab-audio",
        },
      );

    const generatedFilename = `${sourceMeta.name}.vtt`;

    // Warm session cache hit: skip STT AND skip speech model download completely!
    if (cachedMatch && cachedMatch.status !== "partial") {
      const baseTrack = cachedMatch.editedTrack ?? cachedMatch.recognizedTrack;
      const detectedLang =
        baseTrack.language ?? cachedMatch.cacheIdentity?.outputLanguage ?? "";
      const cacheTargetLanguage = cmd.withTranslation
        ? await resolveTargetLanguageForJob(cmd, detectedLang)
        : cmd.targetLanguage;
      if (!isCurrent()) {
        finishCleanup();
        return;
      }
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

    // Now that the audio source is verified valid and no complete cache hit
    // exists, prepare/download the speech model if not already installed.
    const ready = await ensureSpeechModelReady();
    if (ready !== "ready" || !isCurrent()) return;
    task.stage = "recognition";

    const finishedRanges = cachedMatch?.completedRanges ?? [];
    const resumePartial =
      cachedMatch?.status === "partial" &&
      cachedMatch.recognizedTrack.timing === "timed" &&
      finishedRanges.length > 0
        ? cachedMatch
        : null;
    if (resumePartial) coverEarlier?.(finishedRanges);
    const partialTargetLanguage =
      resumePartial && cmd.withTranslation
        ? await resolveTargetLanguageForJob(
            cmd,
            resumePartial.recognizedTrack.language ?? cmd.sourceLanguage,
          )
        : cmd.targetLanguage;
    if (!isCurrent()) {
      finishCleanup();
      return;
    }
    const editedTexts = new Map(
      resumePartial?.editedTrack?.timing === "timed"
        ? resumePartial.editedTrack.cues.map((cue) => [cue.id, cue.text])
        : [],
    );
    const translationOf = (track: SubtitleTrack | undefined) =>
      resumePartial && track
        ? findMatchingCachedTranslation(
            resumePartial,
            track,
            partialTargetLanguage,
            resumePartial.recognizedTrack.language,
          )
        : null;
    const editedTr = translationOf(resumePartial?.editedTrack);
    const cachedPartialTr =
      editedTr ?? translationOf(resumePartial?.recognizedTrack);
    // Cues of any part that will be recognized again would appear twice.
    const initialCues =
      resumePartial?.recognizedTrack.timing === "timed"
        ? resumePartial.recognizedTrack.cues.filter((cue) => {
            const atMs = cue.startMs - sourceMeta.timelineOffsetMs;
            return finishedRanges.some(
              ([start, end]) => atMs >= start - 50 && atMs < end,
            );
          })
        : [];
    // A translation made before an edit does not fit the edited cue.
    const initialCueIds = new Set(
      initialCues
        .filter(
          ({ id, text }) =>
            editedTr !== null || (editedTexts.get(id) ?? text) === text,
        )
        .map((cue) => cue.id),
    );
    const initialTranslations =
      cachedPartialTr?.translatedTrack.timing === "timed"
        ? new Map(
            cachedPartialTr.translatedTrack.cues
              .filter((c) => initialCueIds.has(c.id) && c.text.trim())
              .map((c) => [c.id, c.text]),
          )
        : undefined;

    let targetLanguage = cmd.targetLanguage;
    // A delayed snapshot may still carry the question that a click has answered.
    let answeredPlan: ProgressiveJobSnapshot["pendingTranslationPlan"];
    const translationStageOf = (snap: ProgressiveJobSnapshot) =>
      snap.translationStage === "download_required" &&
      answeredPlan !== undefined &&
      snap.pendingTranslationPlan === answeredPlan
        ? "downloading"
        : snap.translationStage;
    const offerTranslationDownload = (snap: ProgressiveJobSnapshot) => {
      const needed = translationStageOf(snap) === "download_required";
      if (needed === (task.pendingConsent?.kind === "translation")) return;
      if (!needed) {
        task.pendingConsent = undefined;
        return;
      }
      const dismiss = () => {
        task.pendingConsent = undefined;
        showTasks();
      };
      task.pendingConsent = {
        kind: "translation",
        prompt: {
          key:
            snap.pendingTranslationPlan?.kind === "pivot-en"
              ? "translationConsentPivotPrompt"
              : "translationConsentPrompt",
        },
        buttonKey: "translationDownloadAndRun",
        onConfirm: () => {
          dismiss();
          answeredPlan = snap.pendingTranslationPlan;
          // Runs inside the click, so Chrome allows the model download.
          task.setTranslation?.(targetLanguage, true);
          // Chrome may take seconds to tell of it; the click shows at once.
          lastReportedTrStage = "downloading";
          reportProgress();
        },
        onCancel: dismiss,
      };
    };

    // A muted video looks as if it played, but gives nothing to hear.
    const noticeFor = () =>
      live ? { noticeKey: heardState === "muted" ? "listenMuted" : null } : {};
    let lastSnapSentAt = 0;
    let lastCheckpointAt = Date.now();
    let checkpointedMs = -1;
    let lastSnap: ProgressiveJobSnapshot | null = null;
    let lastReportedTrStage: ProgressiveJobSnapshot["translationStage"] | "" =
      "";
    let shownPercent = 0;
    const currentProgress = () => {
      const { activity, percent } = describeGeneration(
        lastSnap,
        live ? heardState : null,
      );
      // New cues raise the amount to translate; the bar must not run back.
      if (percent !== null) shownPercent = Math.max(shownPercent, percent);
      task.status = activityText(
        activity,
        lastSnap,
        live ? live.coveredMs() : null,
      );
      showTasks();
      return {
        progress: task.status,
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
        ...currentProgress(),
        ...(isEndless() ? { totalDurationMs: NO_END } : {}),
        ...(lastReportedTrStage
          ? { translationStage: lastReportedTrStage }
          : {}),
      });
    };
    if (live) reportListening = reportProgress;
    reportProgress();

    /** New subtitles for what the viewer is seeing or about to see. */
    const showsSoon = (snap: ProgressiveJobSnapshot) => {
      const atMs = playheadOf(task);
      return [
        ...(snap.newlyFinalizedOriginalCues ?? []),
        ...(snap.newlyTranslatedCues ?? []),
      ].some(
        ({ startMs, endMs }) =>
          startMs !== null &&
          endMs !== null &&
          endMs > atMs - SOON_MS &&
          startMs < atMs + SOON_MS,
      );
    };

    const pushProgressiveSnap = (snap: ProgressiveJobSnapshot) => {
      if (!isCurrent()) return;
      window.clearTimeout(snapTimer);
      const nowMs = Date.now();
      const translationStage = translationStageOf(snap);
      const stageChanged = translationStage !== lastReportedTrStage;
      const isImmediate =
        stageChanged ||
        showsSoon(snap) ||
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
      lastReportedTrStage = translationStage;
      if (stageChanged) offerTranslationDownload(snap);
      const trErrorKey =
        snap.translationStage === "unsupported"
          ? "translationUnsupportedBrowser"
          : snap.translationStage === "failed"
            ? "translationRouteUnavailable"
            : undefined;
      const checkpoint =
        snap.originalTrack !== null &&
        snap.completedAudioDurationMs !== checkpointedMs &&
        nowMs - lastCheckpointAt >= CHECKPOINT_INTERVAL_MS;
      if (checkpoint) {
        lastCheckpointAt = nowMs;
        checkpointedMs = snap.completedAudioDurationMs;
      }
      const identity =
        checkpoint && snap.originalTrack
          ? cacheIdentityFor(snap.originalTrack, snap.outputLanguage ?? "")
          : undefined;
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "generating",
        ...currentProgress(),
        completedRanges: snap.completedRanges,
        timelineOffsetMs: snap.timelineOffsetMs,
        ...(resumePartial ? { continuesId: resumePartial.id } : {}),
        ...(checkpoint
          ? {
              checkpoint,
              failedChunkIndices: snap.failedSttChunkIndices,
              ...(identity ? { cacheIdentity: identity } : {}),
              ...(snap.intermediateEnglishTrack
                ? { intermediateEnglishTrack: snap.intermediateEnglishTrack }
                : {}),
            }
          : {}),
        completedDurationMs: snap.completedAudioDurationMs,
        totalDurationMs: snap.totalDurationMs,
        failedUnits: snap.failedSttChunkIndices.length,
        hasGaps:
          snap.completedAudioDurationMs < snap.totalDurationMs ||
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
        translationStage,
        ...(trErrorKey ? { translationErrorKey: trErrorKey } : {}),
        translationFailedIds: snap.failedTranslationCueIds,
      });
    };

    const cacheIdentityFor = (
      track: SubtitleTrack,
      outputLanguage: string,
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
            engineId: track.generated?.engineId ?? "whisper-base-q8",
            modelRevision: WHISPER_BASE_Q8_REVISION,
            requestedLanguage: sttLang,
            outputLanguage,
            ...(cmd.playerId ? { playerId: cmd.playerId } : {}),
            ...(cmd.playerMediaKey
              ? { playerMediaKey: cmd.playerMediaKey }
              : {}),
            ...(cmd.frameId !== undefined ? { frameId: cmd.frameId } : {}),
            ...(cmd.documentId ? { documentId: cmd.documentId } : {}),
            documentRevision: cmd.tabRevision,
            timingBasis: track.generated?.timingBasis ?? "media-time",
          }
        : undefined;

    let settlePartial: (value: CancelledGeneration | null) => void = () =>
      undefined;
    task.partialResult = new Promise((resolve) => {
      settlePartial = resolve;
    });
    const session = earlySession ?? loadModel();
    earlySession = null;
    const result = await runProgressiveWindowedSubtitleJob(windowedSource, {
      engine: { ...engine, prepare: () => session },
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
        task.onJump = () => controls.playheadJumped();
      },
      allowTranslationDownload: cmd.allowTranslationDownload,
      translationPreparation,
      getPriorityStartMs: () => playheadOf(task),
      ...(resumePartial
        ? {
            initialCues,
            completedRanges: finishedRanges,
            ...(initialTranslations ? { initialTranslations } : {}),
            editedTexts,
          }
        : {}),
      signal: attempt.signal,
      onSnapshot: pushProgressiveSnap,
    });

    if (refused) throw new Error("audioUnsupportedDrm");

    if (otherVideo && isCurrent()) {
      settlePartial(null);
      // Consent was for the video that was playing, so this one is only offered.
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "error",
        errorCode: "other_video",
        errorKey: "listenOtherVideo",
      });
      finishCleanup();
      return;
    }

    if (!isCurrent()) {
      const cancelledIdentity = result.ok
        ? cacheIdentityFor(result.track, result.outputLanguage)
        : undefined;
      settlePartial(
        result.ok
          ? {
              recognizedTrack: result.track,
              filename: generatedFilename,
              ...(cancelledIdentity
                ? { cacheIdentity: cancelledIdentity }
                : {}),
              completedRanges: result.completedRanges,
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
      finishCleanup();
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

    const cacheIdentity = cacheIdentityFor(result.track, result.outputLanguage);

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
      ...(broadcastEnd
        ? {
            noticeKey:
              broadcastEnd === "limit" ? "listenLimit" : "listenReloaded",
          }
        : {}),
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
      completedDurationMs: result.snapshot.completedAudioDurationMs,
      totalDurationMs: result.snapshot.totalDurationMs,
      failedUnits: result.failedSttChunkIndices.length,
      hasGaps: result.isPartial,
      ...(cacheIdentity ? { cacheIdentity } : {}),
      ...(resumePartial ? { continuesId: resumePartial.id } : {}),
      completedRanges: result.completedRanges,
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
        errorKey: refused
          ? "mediaUnsupportedDrm"
          : mapKnownErrorKey(error, "sttFailed"),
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
    startMs: cmd.priorityStartMs ?? 0,
    controller,
    label: { detail: cmd.resource.name },
    status: { key: "generatingSubtitles" },
  };
  activeTasks.set(cmd.tabId, task);
  showTasks();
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
    void reportPlayback(cmd, false);
    if (activeTasks.get(cmd.tabId)?.jobId === cmd.jobId) {
      activeTasks.delete(cmd.tabId);
    }
    showTasks();
    scheduleIdleCloseCheck();
  };

  let resolvedSource = "";
  let downloadSince: number | null = null;
  const reportDownload = (share: number | undefined) => {
    downloadSince ??= performance.now();
    if (performance.now() - downloadSince < QUIET_START_MS) return;
    const downloadPercent =
      share === undefined
        ? undefined
        : Math.max(0, Math.min(100, Math.round(share * 100)));
    const progress: RunnerProgressText = {
      key: "aiState_downloading",
      ...(downloadPercent !== undefined
        ? { detail: `${downloadPercent}%` }
        : {}),
    };
    task.status = progress;
    showTasks();
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: "downloading_translation",
      detectedSourceLanguage: resolvedSource,
      progress,
      ...(downloadPercent !== undefined ? { downloadPercent } : {}),
    });
  };

  try {
    resolvedSource =
      extra?.resolvedSourceOverride ||
      resolveSourceLanguage({
        explicitSourceLanguage: cmd.sourceLanguage,
        // As before, what was heard or found goes before the file's own tag.
        trackLanguage: cmd.detectedSourceLanguage,
        detectedSourceLanguage: cmd.sourceTrack.language,
      });

    if (!resolvedSource) {
      task.status = { key: "detectingLanguage" };
      showTasks();
      sendUpdate({
        tabId: cmd.tabId,
        tabRevision: cmd.tabRevision,
        jobId: cmd.jobId,
        playerId: cmd.playerId,
        status: "detecting_language",
        progress: { key: "detectingLanguage" },
      });
      const detected = await detectSubtitleLanguage(cmd.sourceTrack.plainText, {
        signal: controller.signal,
        withoutModel: detectInServiceWorker,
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

    let plan =
      extra?.resolvedPlan ??
      (await resolveTranslationRoute({
        sourceLanguage: resolvedSource,
        targetLanguage: resolvedTarget,
      }));
    if (plan.requiresDownload && !navigator.userActivation?.isActive) {
      plan = await awaitPreparedRoute(plan, {
        preparation: translationPreparation,
        signal: controller.signal,
        onWaiting: ({ progress }) => {
          if (isCurrent()) reportDownload(progress);
        },
      });
    }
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
        prompt: {
          key:
            plan.kind === "pivot-en"
              ? "translationConsentPivotPrompt"
              : "translationConsentPrompt",
        },
        buttonKey: "translationDownloadAndRun",
        onConfirm: () => {
          task.pendingConsent = undefined;
          showTasks();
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
      task.status = { detail: pairLabel };
      showTasks();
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

    void reportPlayback(cmd, true);
    task.status = { key: "translatingSubtitles" };
    showTasks();
    sendUpdate({
      tabId: cmd.tabId,
      tabRevision: cmd.tabRevision,
      jobId: cmd.jobId,
      playerId: cmd.playerId,
      status: "translating",
      detectedSourceLanguage: resolvedSource,
      progress: { key: "translatingSubtitles" },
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
        getPriorityStartMs: () => playheadOf(task),
        ...(cmd.initialTranslations
          ? {
              initialTranslations: new Map(
                Object.entries(cmd.initialTranslations),
              ),
            }
          : {}),
        batchSize: 6,
        throttleMs: 220,
        onStateChange: (status) => {
          if (!isCurrent()) return;
          if (status.state === "downloading") reportDownload(status.progress);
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
          const progress: RunnerProgressText = {
            key: "translatingSubtitles",
            detail: `${batch.completed}/${batch.total} · ${pct}%`,
          };
          task.status = progress;
          showTasks();
          sendUpdate({
            tabId: cmd.tabId,
            tabRevision: cmd.tabRevision,
            jobId: cmd.jobId,
            playerId: cmd.playerId,
            status: "translating",
            detectedSourceLanguage: resolvedSource,
            progress,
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
    if (!result.cancelled && result.failedIds.length >= totalCues) {
      // Nothing was translated, so this is no finished translation.
      throw new Error("translationFailed");
    }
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
    startMs: cmd.priorityStartMs ?? 0,
    controller,
    label: { key: "translateSubtitles" },
    status: { key: "translatingSubtitles" },
  };
  activeTasks.set(cmd.tabId, task);
  showTasks();
  if (idleCloseTimer !== null) {
    window.clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  await executeTranslationInsideTask(task, cmd);
}

/** Starts the one engine that runs every subtitle job. */
export function startRunner(runnerHost: RunnerHost): void {
  host = runnerHost;
  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      if (
        sender.id !== chrome.runtime.id ||
        typeof message !== "object" ||
        !message
      ) {
        return;
      }
      if (isPlaybackAnchorMessage(message)) {
        takePlaybackReport(message, sender.tab?.id);
        return;
      }
      const cmd = message as RunnerCommand;
      if (cmd.type === "RUNNER_PING") {
        // A job is about to be sent, so stay for it.
        scheduleIdleCloseCheck();
        const jobIds = [
          ...[...activeTasks.values()].map((task) => task.jobId),
          ...unconfirmedEnds,
        ];
        void Promise.resolve(host.ownTabId?.()).then((tabId) =>
          sendResponse({ ok: true, tabId, jobIds }),
        );
        return true;
      }
      if (cmd.type === "RUNNER_SET_TRANSLATION") {
        const task = activeTasks.get(cmd.tabId);
        if (task?.jobId === cmd.jobId) {
          task.setTranslation?.(
            cmd.targetLanguage,
            cmd.allowTranslationDownload,
          );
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
      if (cmd.type === "RUNNER_CONFIRM_TRANSLATION_CONSENT") {
        // Chrome passes a click in the panel on with the message, also through
        // the service worker. Without it, no model can be downloaded here.
        const task = activeTasks.get(cmd.tabId);
        const consent = task?.jobId === cmd.jobId ? task.pendingConsent : null;
        const confirms =
          consent?.kind === "translation" &&
          navigator.userActivation?.isActive === true;
        if (confirms) consent.onConfirm();
        // Without a question left, an earlier click has answered it.
        const isAnswered = task?.jobId === cmd.jobId && !task.pendingConsent;
        sendResponse({ ok: confirms || isAnswered });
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

  showTasks();
  void chrome.runtime
    .sendMessage({ type: "RUNNER_READY" } satisfies RunnerRuntimeMessage)
    .catch(() => undefined);
}
