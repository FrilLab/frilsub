import {
  ACTIVATION_KEY,
  HOST_ACCESS,
  hasCrossSiteAccess,
  validActivation,
} from "../lib/activation";
import {
  getSessionTargetLanguage,
  normalizeTranslationLanguageTag,
  saveSessionTargetLanguage,
} from "../lib/ai/languages";
import { detectAudioResource, isReplayableAudio } from "../lib/audio/detector";
import {
  addAudioResource,
  clearTabAudioResources,
  findAudioResource,
  getTabAudioResources,
  sanitizeAudioEntry,
} from "../lib/audio/storage";
import { setTabAppearance } from "../lib/badge";
import {
  createCaptureListener,
  releaseUnpairedCaptureAccess,
} from "../lib/capture-listener";
import {
  addSite,
  canCapture,
  getDetectionSettings,
  saveDetectionSettings,
} from "../lib/detection-state";
import { isExtensionMessage, isPanelRuntimeMessage } from "../lib/messaging";
import {
  hasHostAccess,
  isReplayable,
  isSafeSubtitleMime,
  webOrigin,
} from "../lib/permissions";
import {
  addSubtitle,
  clearTab,
  excludeSubtitle,
  findSubtitle,
  getTabSubtitles,
} from "../lib/storage";
import {
  clearDetectedGeneratedTranscripts,
  clearTabGeneratedTranscripts,
  findMatchingCachedTranslation,
  getTabGeneratedTranscripts,
  removeGeneratedTranscript,
  saveGeneratedTranscript,
  saveGeneratedTranslation,
  updateGeneratedTranscriptEdit,
} from "../lib/stt/history";
import { detectSubtitle } from "../lib/subtitles/detector";
import { fetchSubtitle } from "../lib/subtitles/fetcher";
import { parseSubtitleTrack } from "../lib/subtitles/parser";
import {
  pushFloatingPanelUpdate,
  stopVideoOverlay,
} from "../lib/video/overlay";
import { buildFloatingPanelPayload } from "../lib/video/panel-payload";
import {
  clearTabPanelState,
  createEmptyTabPanelState,
  findCachedTabTranslation,
  getFloatingPanelPosition,
  getTabPanelState,
  saveFloatingPanelPosition,
  saveTabPanelState,
  type TabPanelState,
} from "../lib/video/panel-state";
import type { ExtensionMessage, PanelRuntimeMessage } from "../types/subtitle";

const MAX_IN_FLIGHT = 2;
const requests = new Map<AbortController, number>();
let queue: Promise<void> = Promise.resolve();
let sequence = 0;
let globalRevision = 0;
const tabRevisions = new Map<number, number>();

function revisionFor(tabId: number): number {
  return Math.max(globalRevision, tabRevisions.get(tabId) ?? 0);
}

function serial<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function invalidate(tabId?: number) {
  sequence += 1;
  if (tabId === undefined) {
    globalRevision = sequence;
    tabRevisions.clear();
  } else tabRevisions.set(tabId, sequence);
  for (const [controller, id] of requests) {
    if (tabId === undefined || id === tabId) controller.abort();
  }
}

async function resetCapture(clearActivation = true, clearAllGenerated = true) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined ? Promise.resolve() : stopVideoOverlay(tab.id),
    ),
  );
  const data = await chrome.storage.session.get(null);
  const subtitleKeys = Object.keys(data).filter((key) => /^tab:\d+$/.test(key));
  const audioKeys = Object.keys(data).filter((key) =>
    /^audioTab:\d+$/.test(key),
  );
  const generatedKeys = Object.keys(data).filter((key) =>
    /^generatedTab:\d+$/.test(key),
  );
  const panelKeys = Object.keys(data).filter((key) =>
    /^panelState:\d+$/.test(key),
  );
  await chrome.storage.session.remove([
    ...subtitleKeys,
    ...audioKeys,
    ...panelKeys,
    ...(clearAllGenerated ? generatedKeys : []),
    "captureScope",
    ...(clearActivation ? [ACTIVATION_KEY] : []),
  ]);
  if (!clearAllGenerated) {
    await Promise.all(
      generatedKeys.map((key) =>
        clearDetectedGeneratedTranscripts(Number(key.slice(13))),
      ),
    );
  }
  await Promise.all(
    subtitleKeys.map((key) => setTabAppearance(Number(key.slice(4)), false, 0)),
  );
}

async function authorizedOrigin(tabId: number): Promise<string | undefined> {
  const settings = await getDetectionSettings();
  if (!settings.enabled || !(await hasCrossSiteAccess())) return undefined;
  const tab = await chrome.tabs.get(tabId);
  const origin = webOrigin(tab.url);
  if (
    !origin ||
    !canCapture(settings, origin) ||
    (tab.pendingUrl && webOrigin(tab.pendingUrl) !== origin) ||
    !(await hasHostAccess(origin))
  )
    return undefined;
  return origin;
}

async function cancelPendingForTab(tabId: number) {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (validActivation(pending) && pending.tabId === tabId)
    await chrome.storage.session.remove(ACTIVATION_KEY);
}

// The popup may close during native consent. Finish the explicit session
// intent in the worker without requiring another click.
async function completeActivation() {
  const data = await chrome.storage.session.get(ACTIVATION_KEY);
  const pending = data[ACTIVATION_KEY];
  if (!validActivation(pending)) {
    if (pending) await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  if (!(await capture.sync())) return;
  const tab = await chrome.tabs.get(pending.tabId).catch(() => undefined);
  if (
    !tab?.active ||
    tab.pendingUrl ||
    webOrigin(tab.url) !== pending.origin ||
    !(await hasHostAccess(pending.origin))
  ) {
    await chrome.storage.session.remove(ACTIVATION_KEY);
    return;
  }
  const settings = await getDetectionSettings();
  await saveDetectionSettings(
    addSite({ ...settings, enabled: true }, pending.origin),
  );
  await chrome.storage.session.remove(ACTIVATION_KEY);
  await refreshAllActions();
}

async function stateFor(tabId: number) {
  const settings = await getDetectionSettings();
  const tab = await chrome.tabs.get(tabId);
  const origin = webOrigin(tab.url);
  const crossSiteGranted = await hasCrossSiteAccess();
  const granted =
    crossSiteGranted &&
    !!origin &&
    (!tab.pendingUrl || webOrigin(tab.pendingUrl) === origin) &&
    (await hasHostAccess(origin));
  const allowed = !!origin && settings.sites.includes(origin);
  const active = settings.enabled && granted && allowed;
  const subtitles = active
    ? (await getTabSubtitles(tabId)).filter(
        (entry) => entry.pageOrigin === origin,
      )
    : [];
  const audioResources = active
    ? (await getTabAudioResources(tabId))
        .filter((entry) => entry.pageOrigin === origin)
        .map(sanitizeAudioEntry)
    : [];
  const generatedTranscripts = await getTabGeneratedTranscripts(tabId);
  const existingPanelState = await getTabPanelState(tabId);
  const panelState =
    existingPanelState && existingPanelState.pageOrigin === (origin ?? "")
      ? existingPanelState
      : null;
  await setTabAppearance(tabId, active, subtitles.length);
  return {
    ok: true,
    enabled: settings.enabled,
    allowed,
    granted,
    crossSiteGranted,
    origin,
    tabRevision: revisionFor(tabId),
    subtitles,
    audioResources,
    generatedTranscripts,
    panelState,
  };
}

// Refresh even tabs with zero detections; those tabs have no storage entry.
async function refreshAllActions() {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map((tab) =>
      tab.id === undefined
        ? Promise.resolve()
        : stateFor(tab.id).catch(() => undefined),
    ),
  );
}

async function reconcileCapture() {
  if (await capture.sync()) {
    await completeActivation();
  } else {
    // Preserve in-progress consent across a cold start. Never auto-enroll.
    invalidate();
    const settings = await getDetectionSettings();
    if (settings.enabled || settings.sites.length)
      await saveDetectionSettings({ enabled: false, sites: [] });
    await resetCapture(false);
    const pending = await chrome.storage.session.get(ACTIVATION_KEY);
    if (!validActivation(pending[ACTIVATION_KEY]))
      await releaseUnpairedCaptureAccess();
  }
  await refreshAllActions();
}

const capture = createCaptureListener((details): undefined => {
  if (details.tabId < 0) return;
  const headerValue = (name: string) =>
    details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === name,
    )?.value ?? "";
  const contentType = headerValue("content-type");

  if (isReplayable(details.method, details.statusCode, details.type)) {
    if (isSafeSubtitleMime(contentType)) {
      const candidate = detectSubtitle(details.url, contentType);
      if (candidate && webOrigin(details.url)) {
        const observedRevision = revisionFor(details.tabId);
        void serial(async () => {
          const origin = await authorizedOrigin(details.tabId);
          if (
            !origin ||
            webOrigin(details.initiator) !== origin ||
            !(await hasHostAccess(details.url)) ||
            observedRevision !== revisionFor(details.tabId)
          )
            return;
          const added = await addSubtitle(details.tabId, {
            id: crypto.randomUUID(),
            url: details.url,
            name: candidate.name,
            format: candidate.format,
            contentType,
            detectedAt: Date.now(),
            pageOrigin: origin,
          });
          if (added) {
            await stateFor(details.tabId);
          }
        }).catch(() => undefined);
        return;
      }
    }
  }

  if (isReplayableAudio(details.method, details.statusCode, details.type)) {
    const audioCandidate = detectAudioResource(
      details.url,
      contentType,
      headerValue("content-length") || undefined,
      headerValue("content-range") || undefined,
    );
    if (!audioCandidate || !webOrigin(details.url)) return;
    const observedRevision = revisionFor(details.tabId);
    void serial(async () => {
      const origin = await authorizedOrigin(details.tabId);
      if (
        !origin ||
        webOrigin(details.initiator) !== origin ||
        !(await hasHostAccess(details.url)) ||
        observedRevision !== revisionFor(details.tabId)
      )
        return;
      await addAudioResource(details.tabId, {
        id: crypto.randomUUID(),
        url: details.url,
        urlHash: audioCandidate.urlHash,
        canonicalPath: audioCandidate.canonicalPath,
        name: audioCandidate.name,
        format: audioCandidate.format,
        kind: audioCandidate.kind,
        contentType,
        contentLength: audioCandidate.contentLength,
        timelineOffsetMs: audioCandidate.timelineOffsetMs,
        detectedAt: Date.now(),
        pageOrigin: origin,
        ...(audioCandidate.unsupportedReason
          ? { unsupportedReason: audioCandidate.unsupportedReason }
          : {}),
      });
    }).catch(() => undefined);
  }
});

export default defineBackground(() => {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status !== "loading" && !changeInfo.url) return;
    invalidate(tabId);
    void serial(async () => {
      await stopVideoOverlay(tabId);
      await clearTab(tabId);
      await clearTabAudioResources(tabId);
      await clearTabGeneratedTranscripts(tabId);
      await clearTabPanelState(tabId);
      await cancelPendingForTab(tabId);
      await stateFor(tabId);
    }).catch(() => undefined);
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void serial(() => stateFor(tabId)).catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    invalidate(tabId);
    void serial(async () => {
      await clearTab(tabId);
      await clearTabAudioResources(tabId);
      await clearTabGeneratedTranscripts(tabId);
      await clearTabPanelState(tabId);
      await cancelPendingForTab(tabId);
      tabRevisions.delete(tabId);
    }).catch(() => undefined);
  });
  chrome.permissions.onAdded.addListener((permission) => {
    if (
      permission.permissions?.includes("webRequest") ||
      permission.origins?.some(
        (origin) =>
          HOST_ACCESS.includes(origin) ||
          origin === "<all_urls>" ||
          origin === "*://*/*",
      )
    )
      void serial(reconcileCapture).catch(() => undefined);
  });
  chrome.permissions.onRemoved.addListener(() => {
    capture.detach();
    invalidate();
    // Conservative: any revocation clears capture state and signed URLs.
    void serial(async () => {
      await saveDetectionSettings({ enabled: false, sites: [] });
      await resetCapture();
      await releaseUnpairedCaptureAccess();
      await refreshAllActions();
    }).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id) return;

      const popupUrl = chrome.runtime.getURL("popup.html");
      const fromPopup =
        sender.url === popupUrl ||
        (typeof sender.url === "string" &&
          sender.url.startsWith(`${popupUrl}?`));

      if (fromPopup && isExtensionMessage(message)) {
        void handle(message)
          .then(sendResponse)
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : "requestFailed",
            });
          });
        return true;
      }

      if (
        !fromPopup &&
        sender.frameId === 0 &&
        typeof sender.tab?.id === "number" &&
        isPanelRuntimeMessage(message)
      ) {
        const senderTabId = sender.tab.id;
        const senderOrigin = webOrigin(sender.url);
        if (!senderOrigin) return;
        void handlePanelMessage(senderTabId, senderOrigin, message)
          .then(sendResponse)
          .catch((error: unknown) => {
            sendResponse({
              ok: false,
              error: error instanceof Error ? error.message : "requestFailed",
            });
          });
        return true;
      }
    },
  );

  // Register synchronously when the optional API is available. The first
  // response that wakes an idle worker must not wait for a permission promise.
  capture.attach();
  // Reconcile externally changed grants, without delaying wake-up delivery.
  void serial(reconcileCapture).catch(() => undefined);
});

async function handlePanelMessage(
  tabId: number,
  senderOrigin: string,
  message: PanelRuntimeMessage,
): Promise<Record<string, unknown>> {
  return serial(async () => {
    const hasScripting = await chrome.permissions.contains({
      permissions: ["scripting"],
    });
    if (!hasScripting) throw new Error("permissionDenied");
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab || webOrigin(tab.url) !== senderOrigin) {
      throw new Error("permissionDenied");
    }

    if (message.type === "PANEL_SET_POSITION") {
      await saveFloatingPanelPosition(message.position);
      return { ok: true };
    }

    const existing =
      (await getTabPanelState(tabId)) ??
      createEmptyTabPanelState(
        tabId,
        revisionFor(tabId),
        senderOrigin,
        await getSessionTargetLanguage(),
      );

    if (existing.pageOrigin && existing.pageOrigin !== senderOrigin) {
      throw new Error("permissionDenied");
    }

    if (message.type === "PANEL_CLOSED_BY_USER") {
      const next: TabPanelState = {
        ...existing,
        panelOpen: false,
        panelClosedEpoch: existing.panelClosedEpoch + 1,
      };
      await saveTabPanelState(tabId, next);
      return { ok: true, panelState: next };
    }

    if (message.type === "PANEL_VIDEO_REPLACED") {
      const next: TabPanelState = {
        ...existing,
        selectedSourceKind: null,
        selectedSourceId: null,
        selectedFilename: null,
        originalTrack: null,
        translatedTrack: null,
        translationRouteKind: null,
        translationFailedIds: [],
        view: "original",
        detectedSourceLanguage: "",
        translationStatus: { state: "idle" },
        generationStatus: { state: "idle" },
      };
      await saveTabPanelState(tabId, next);
      if (next.panelOpen) {
        const position = await getFloatingPanelPosition();
        await pushFloatingPanelUpdate(
          tabId,
          buildFloatingPanelPayload(next, position),
        );
      }
      return { ok: true, panelState: next };
    }

    if (message.type === "PANEL_SET_VIEW") {
      const next: TabPanelState = { ...existing, view: message.view };
      await saveTabPanelState(tabId, next);
      return { ok: true, panelState: next };
    }

    if (message.type === "PANEL_SELECT_PLAYER") {
      const next: TabPanelState = {
        ...existing,
        selectedPlayerId: message.playerId || null,
      };
      await saveTabPanelState(tabId, next);
      return { ok: true, panelState: next };
    }

    if (message.type === "PANEL_SET_LANGUAGES") {
      const nextSource = message.sourceLanguage
        ? (normalizeTranslationLanguageTag(message.sourceLanguage) ?? "")
        : "";
      const nextTarget =
        normalizeTranslationLanguageTag(message.targetLanguage) ??
        existing.targetLanguage;
      await saveSessionTargetLanguage(nextTarget);

      // Reuse cached translation for the new target language if valid without rerunning STT.
      const effectiveSource =
        nextSource ||
        existing.detectedSourceLanguage ||
        existing.originalTrack?.language ||
        "";
      let cached = findCachedTabTranslation(
        existing,
        existing.selectedSourceId,
        existing.originalTrack,
        nextTarget,
        effectiveSource,
      );
      if (
        !cached &&
        existing.selectedSourceKind === "generated" &&
        existing.selectedSourceId &&
        existing.originalTrack
      ) {
        const generated = await getTabGeneratedTranscripts(tabId);
        const record = generated.find(
          (r) => r.id === existing.selectedSourceId,
        );
        if (record) {
          cached = findMatchingCachedTranslation(
            record,
            existing.originalTrack,
            nextTarget,
            effectiveSource,
          );
        }
      }

      const next: TabPanelState = {
        ...existing,
        sourceLanguage: nextSource,
        targetLanguage: nextTarget,
        translatedTrack: cached ? cached.translatedTrack : null,
        translationRouteKind: cached ? cached.routeKind : null,
        translationFailedIds: cached ? [...cached.failedIds] : [],
        translationStatus: cached ? { state: "ready" } : { state: "idle" },
      };
      await saveTabPanelState(tabId, next);
      if (next.panelOpen) {
        const position = await getFloatingPanelPosition();
        await pushFloatingPanelUpdate(
          tabId,
          buildFloatingPanelPayload(next, position),
        );
      }
      return { ok: true, panelState: next };
    }

    if (message.type === "PANEL_REQUEST_TRANSLATE") {
      if (!existing.originalTrack) {
        return { ok: false, reason: "no_subtitles" };
      }
      const effectiveSource =
        existing.sourceLanguage ||
        existing.detectedSourceLanguage ||
        existing.originalTrack.language ||
        "";
      let cached = findCachedTabTranslation(
        existing,
        existing.selectedSourceId,
        existing.originalTrack,
        existing.targetLanguage,
        effectiveSource,
      );
      if (
        !cached &&
        existing.selectedSourceKind === "generated" &&
        existing.selectedSourceId
      ) {
        const generated = await getTabGeneratedTranscripts(tabId);
        const record = generated.find(
          (r) => r.id === existing.selectedSourceId,
        );
        if (record) {
          cached = findMatchingCachedTranslation(
            record,
            existing.originalTrack,
            existing.targetLanguage,
            effectiveSource,
          );
        }
      }

      if (cached && cached.status === "complete") {
        const next: TabPanelState = {
          ...existing,
          translatedTrack: cached.translatedTrack,
          translationRouteKind: cached.routeKind,
          translationFailedIds: [...cached.failedIds],
          view: "translated",
          translationStatus: { state: "ready" },
        };
        await saveTabPanelState(tabId, next);
        if (next.panelOpen) {
          const position = await getFloatingPanelPosition();
          await pushFloatingPanelUpdate(
            tabId,
            buildFloatingPanelPayload(next, position),
          );
        }
        return { ok: true, fromCache: true };
      }

      // Forward to an already-open FrilSub popup/extension document if present.
      const popupHandled = (await chrome.runtime
        .sendMessage({ type: "EXECUTE_PANEL_TRANSLATE", tabId })
        .catch(() => null)) as { ok?: boolean } | null;

      if (popupHandled?.ok) {
        return { ok: true };
      }

      // Chrome Translator API / model download consent requires an extension
      // document context. Never fake translation silently.
      const next: TabPanelState = {
        ...existing,
        translationStatus: { state: "needs_popup" },
      };
      await saveTabPanelState(tabId, next);
      if (next.panelOpen) {
        const position = await getFloatingPanelPosition();
        await pushFloatingPanelUpdate(
          tabId,
          buildFloatingPanelPayload(next, position),
        );
      }
      return { ok: false, reason: "open_popup_required" };
    }

    return { ok: false };
  });
}

async function handle(
  message: ExtensionMessage,
): Promise<Record<string, unknown>> {
  if (message.type === "GET_STATE")
    return serial(() => stateFor(message.tabId));
  if (message.type === "SYNC_TAB_PANEL_STATE") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const existing = await getTabPanelState(message.tabId);
      const incoming = message.state as unknown as TabPanelState;
      const incomingEpoch =
        typeof incoming.panelClosedEpoch === "number"
          ? incoming.panelClosedEpoch
          : 0;
      const existingEpoch = existing?.panelClosedEpoch ?? 0;
      const explicitReopen =
        Boolean(incoming.panelOpen) && incomingEpoch >= existingEpoch;
      const panelOpen =
        existing && incomingEpoch < existingEpoch
          ? false
          : explicitReopen || Boolean(incoming.panelOpen);
      const merged: TabPanelState = {
        ...incoming,
        tabId: message.tabId,
        revision: message.revision,
        panelOpen,
        panelClosedEpoch: Math.max(incomingEpoch, existingEpoch),
      };
      const saved = await saveTabPanelState(message.tabId, merged);
      if (saved.panelOpen) {
        const position = await getFloatingPanelPosition();
        await pushFloatingPanelUpdate(
          message.tabId,
          buildFloatingPanelPayload(saved, position),
        );
      }
      return { ok: true, panelState: saved };
    });
  }
  if (message.type === "STOP_DETECTION") {
    invalidate();
    return serial(async () => {
      const settings = await getDetectionSettings();
      await saveDetectionSettings({ ...settings, enabled: false });
      await resetCapture(true, false);
      await refreshAllActions();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "BEGIN_ACTIVATION") {
    return serial(async () => {
      const tab = await chrome.tabs.get(message.tabId);
      const origin = webOrigin(tab.url);
      if (!tab.active || !origin || origin !== message.origin || tab.pendingUrl)
        throw new Error("permissionDenied");
      await chrome.storage.session.set({
        [ACTIVATION_KEY]: {
          id: message.id,
          tabId: message.tabId,
          origin,
          createdAt: Date.now(),
        },
      });
      await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "FINISH_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await completeActivation();
      return stateFor(message.tabId);
    });
  }
  if (message.type === "CANCEL_ACTIVATION") {
    return serial(async () => {
      const data = await chrome.storage.session.get(ACTIVATION_KEY);
      const pending = data[ACTIVATION_KEY];
      if (
        validActivation(pending) &&
        pending.id === message.id &&
        pending.tabId === message.tabId
      )
        await chrome.storage.session.remove(ACTIVATION_KEY);
      return { ok: true };
    });
  }
  if (message.type === "SAVE_GENERATED_TRANSCRIPT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const saved = await saveGeneratedTranscript(
        message.tabId,
        message.track,
        message.filename,
        {
          ...(message.cacheIdentity
            ? { cacheIdentity: message.cacheIdentity }
            : {}),
          ...(message.status ? { status: message.status } : {}),
          ...(message.coveredThroughMs !== undefined
            ? { coveredThroughMs: message.coveredThroughMs }
            : {}),
          ...(message.completedChunkIndices
            ? { completedChunkIndices: message.completedChunkIndices }
            : {}),
          ...(message.failedChunkIndices
            ? { failedChunkIndices: message.failedChunkIndices }
            : {}),
        },
      );
      return {
        ok: saved !== null,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "UPDATE_GENERATED_EDIT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await updateGeneratedTranscriptEdit(
        message.tabId,
        message.id,
        message.editedTrack,
      );
      return {
        ok: true,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "SAVE_GENERATED_TRANSLATION") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      const saved = await saveGeneratedTranslation(
        message.tabId,
        message.id,
        message.entry,
      );
      return {
        ok: saved !== null,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "REMOVE_GENERATED_TRANSCRIPT") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await removeGeneratedTranscript(message.tabId, message.id);
      return {
        ok: true,
        records: await getTabGeneratedTranscripts(message.tabId),
      };
    });
  }
  if (message.type === "CLEAR_GENERATED_TRANSCRIPTS") {
    return serial(async () => {
      if (message.revision !== revisionFor(message.tabId)) {
        return { ok: false, error: "staleRevision" };
      }
      await clearTabGeneratedTranscripts(message.tabId);
      return {
        ok: true,
        records: [],
      };
    });
  }
  if (message.type === "AUTHORIZE_AUDIO_FETCH") {
    return serial(async () => {
      const origin = await authorizedOrigin(message.tabId);
      if (!origin) throw new Error("permissionDenied");
      const item = await findAudioResource(message.tabId, message.id);
      if (!item || item.pageOrigin !== origin || !webOrigin(item.url))
        throw new Error("audioUnavailable");
      if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
      if (item.kind === "unsupported-stream")
        throw new Error("audioUnsupportedStream");
      if (item.unsupportedReason === "oversized")
        throw new Error("audioTooLarge");
      return { ok: true, resource: item };
    });
  }
  const controller = new AbortController();
  const requestRevision = revisionFor(message.tabId);
  try {
    const entry = await serial(async () => {
      const origin = await authorizedOrigin(message.tabId);
      if (!origin) throw new Error("permissionDenied");
      const item = await findSubtitle(message.tabId, message.id);
      if (!item || item.pageOrigin !== origin || !webOrigin(item.url))
        throw new Error("subtitleUnavailable");
      if (!(await hasHostAccess(item.url))) throw new Error("permissionDenied");
      if (requestRevision !== revisionFor(message.tabId))
        throw new Error("subtitleUnavailable");
      if (requests.size >= MAX_IN_FLIGHT) throw new Error("requestFailed");
      requests.set(controller, message.tabId);
      return item;
    });
    const content = await fetchSubtitle(
      entry.url,
      entry.name,
      entry.format,
      controller.signal,
    );
    const analysis = parseSubtitleTrack(content.text, entry.format, {
      trackId: entry.id,
      filename: content.filename,
      contentType: content.contentType,
    });
    return await serial(async () => {
      if (
        controller.signal.aborted ||
        requestRevision !== revisionFor(message.tabId) ||
        (await authorizedOrigin(message.tabId)) !== entry.pageOrigin ||
        !(await hasHostAccess(entry.url)) ||
        !(await findSubtitle(message.tabId, message.id))
      )
        throw new Error("subtitleUnavailable");
      if (analysis.kind === "thumbnail") {
        await excludeSubtitle(message.tabId, entry.id);
        await stateFor(message.tabId);
        return { ok: false, error: "thumbnailExcluded" };
      }
      return {
        ok: true,
        content: {
          base64: content.base64,
          contentType: content.contentType,
          filename: content.filename,
          extractedText: analysis.text,
          ...("track" in analysis ? { track: analysis.track } : {}),
        },
      };
    });
  } finally {
    requests.delete(controller);
  }
}
