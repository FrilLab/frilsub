import { useCallback, useEffect, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { SubtitleList } from "../../components/subtitle-list";
import { SubtitlePreview } from "../../components/subtitle-preview";
import { Button } from "../../components/ui/button";
import { Separator } from "../../components/ui/separator";
import { Switch } from "../../components/ui/switch";
import { CAPTURE_ACCESS } from "../../lib/activation";
import {
  editedTextExport,
  getSessionMemo,
  MAX_DRAFT_LENGTH,
  MAX_MEMO_LENGTH,
  type SubtitleDraft,
  saveSessionMemo,
} from "../../lib/editor";
import { countCodePoints } from "../../lib/subtitles/detector";
import { textFilename } from "../../lib/subtitles/parser";
import type {
  SubtitleEntry,
  SubtitlePreviewContent,
} from "../../types/subtitle";

// Compile-time flags shared with the WXT entrypoint filter.
declare const __FRILSUB_AI_POC__: boolean;
declare const __FRILSUB_STT_POC__: boolean;

type Reply<T> = ({ ok: true } & T) | { ok: false; error?: string };
type DetectionState = {
  enabled: boolean;
  allowed: boolean;
  granted: boolean;
  origin: string | null;
  crossSiteGranted: boolean;
  subtitles: SubtitleEntry[];
};
const message = (key: string, substitution?: string) =>
  chrome.i18n.getMessage(key, substitution);
const localizedError = (error: unknown) => {
  const key = error instanceof Error ? error.message : "";
  return message(
    [
      "timeout",
      "responseTooLarge",
      "permissionDenied",
      "permissionUnavailable",
      "invalidUrl",
      "subtitleUnavailable",
      "thumbnailExcluded",
      "http403",
      "http404",
      "http429",
      "http500",
    ].includes(key)
      ? key
      : "requestFailed",
  );
};

export default function App() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [items, setItems] = useState<SubtitleEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<SubtitleDraft | null>(null);
  const [memo, setMemo] = useState("");
  const [memoReady, setMemoReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [state, setState] = useState<DetectionState | null>(null);
  const [permissionPending, setPermissionPending] = useState(false);
  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const refreshRequestId = useRef(0);

  const clearSelection = useCallback(() => {
    selectionRequestId.current += 1;
    selectedRef.current = null;
    setSelected(null);
    setDraft(null);
    setLoading(false);
  }, []);

  const clearPreview = useCallback(() => {
    accessRevision.current += 1;
    clearSelection();
    setItems([]);
    setBusyId(null);
  }, [clearSelection]);

  useEffect(() => {
    let mounted = true;
    void getSessionMemo()
      .then((text) => {
        if (mounted) setMemo(text);
      })
      .catch(() => {
        if (mounted) toast.error(message("memoLoadFailed"));
      })
      .finally(() => {
        if (mounted) setMemoReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const changeText = (text: string) => {
    if (loading) return;
    if (draft) {
      setDraft({ ...draft, text: text.slice(0, MAX_DRAFT_LENGTH) });
      return;
    }
    if (!memoReady) return;
    const next = text.slice(0, MAX_MEMO_LENGTH);
    setMemo(next);
    // Send immediately so closing the popup cannot cancel a debounce timer.
    void saveSessionMemo(next).catch(() => {
      toast.error(message("memoSaveFailed"));
    });
  };

  const refresh = useCallback(
    async (id: number) => {
      const requestId = ++refreshRequestId.current;
      const revision = accessRevision.current;
      const response = (await chrome.runtime.sendMessage({
        type: "GET_STATE",
        tabId: id,
      })) as Reply<DetectionState>;
      if (
        !response.ok ||
        requestId !== refreshRequestId.current ||
        revision !== accessRevision.current
      )
        return;
      if (
        !response.enabled ||
        !response.allowed ||
        !response.granted ||
        (selectedRef.current &&
          !response.subtitles.some((item) => item.id === selectedRef.current))
      )
        clearPreview();
      setState(response);
      setItems(response.subtitles);
    },
    [clearPreview],
  );

  useEffect(() => {
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        const id = tabs[0]?.id;
        if (id !== undefined) setTabId(id);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (tabId === null) return;
    const update = () => void refresh(tabId).catch(() => undefined);
    update();
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (
        area === "session" &&
        (changes[`tab:${tabId}`] || changes.detectionSettings)
      ) {
        if (changes.detectionSettings) clearPreview();
        update();
      }
    };
    const onNavigation = (
      id: number,
      change: { status?: string; url?: string },
    ) => {
      if (id !== tabId || (change.status !== "loading" && !change.url)) return;
      clearPreview();
      update();
    };
    const onAdded = update;
    const onRemoved = () => {
      clearPreview();
      onAdded();
    };
    chrome.tabs.onUpdated.addListener(onNavigation);
    chrome.storage.onChanged.addListener(onChanged);
    chrome.permissions.onAdded.addListener(onAdded);
    chrome.permissions.onRemoved.addListener(onRemoved);
    return () => {
      chrome.tabs.onUpdated.removeListener(onNavigation);
      chrome.storage.onChanged.removeListener(onChanged);
      chrome.permissions.onAdded.removeListener(onAdded);
      chrome.permissions.onRemoved.removeListener(onRemoved);
    };
  }, [clearPreview, refresh, tabId]);

  const toggleDetection = async (enabled: boolean) => {
    if (tabId === null || !state) return;
    setPermissionPending(true);
    if (!enabled) clearPreview();
    const id = crypto.randomUUID();
    try {
      if (enabled) {
        if (!state.origin) throw new Error("permissionUnavailable");
        // Send the intent before opening the native prompt. Do not await
        // before permissions.request: it needs the original click gesture.
        const intent = chrome.runtime.sendMessage({
          type: "BEGIN_ACTIVATION",
          tabId,
          origin: state.origin,
          id,
        }) as Promise<Reply<DetectionState>>;
        const permission = state.crossSiteGranted
          ? Promise.resolve(true)
          : chrome.permissions.request(CAPTURE_ACCESS);
        const [response, granted] = await Promise.all([intent, permission]);
        if (!granted || !response.ok) throw new Error("permissionDenied");
        const finished = (await chrome.runtime.sendMessage({
          type: "FINISH_ACTIVATION",
          tabId,
          id,
        })) as Reply<DetectionState>;
        if (!finished.ok || !finished.enabled || !finished.allowed)
          throw new Error("permissionDenied");
      } else {
        const response = (await chrome.runtime.sendMessage({
          type: "STOP_DETECTION",
          tabId,
        })) as Reply<DetectionState>;
        if (!response.ok) throw new Error("requestFailed");
      }
      await refresh(tabId);
    } catch (error) {
      if (enabled)
        await chrome.runtime
          .sendMessage({ type: "CANCEL_ACTIVATION", tabId, id })
          .catch(() => undefined);
      toast.error(localizedError(error));
      await refresh(tabId).catch(() => undefined);
    } finally {
      setPermissionPending(false);
    }
  };

  const fetchEntry = async (
    entry: SubtitleEntry,
  ): Promise<SubtitlePreviewContent> => {
    // Background checks both previously granted origins; no extra prompt here.
    const response = (await chrome.runtime.sendMessage({
      type: "GET_CONTENT",
      tabId,
      id: entry.id,
    })) as Reply<{ content: SubtitlePreviewContent }>;
    if (!response.ok) throw new Error(response.error ?? "requestFailed");
    return response.content;
  };

  const selectEntry = async (entry: SubtitleEntry) => {
    if (selectedRef.current === entry.id) {
      clearSelection();
      return;
    }
    const requestId = ++selectionRequestId.current;
    selectedRef.current = entry.id;
    setSelected(entry.id);
    setDraft(null);
    setLoading(true);
    try {
      const fetched = await fetchEntry(entry);
      if (requestId === selectionRequestId.current) {
        const parsed = fetched.extractedText;
        if (parsed === null) {
          clearSelection();
          toast.error(message("parseUnavailable"));
        } else {
          setDraft({ id: entry.id, text: parsed, filename: fetched.filename });
        }
      }
    } catch (error) {
      if (requestId === selectionRequestId.current) {
        clearSelection();
        toast.error(localizedError(error));
      }
    } finally {
      if (requestId === selectionRequestId.current) setLoading(false);
    }
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  };

  const downloadEntry = async (
    entry: SubtitleEntry,
    mode: "original" | "text",
  ) => {
    if (tabId === null) return;
    setBusyId(entry.id);
    const revision = accessRevision.current;
    try {
      // Export the exact local editor snapshot without a second HTTP fetch.
      const edited = mode === "text" ? editedTextExport(draft, entry.id) : null;
      if (edited) {
        downloadBlob(
          new Blob([edited.text], { type: "text/plain;charset=utf-8" }),
          edited.filename,
        );
        return;
      }
      const fetched = await fetchEntry(entry);
      if (revision !== accessRevision.current) return;
      if (mode === "text") {
        const parsed = fetched.extractedText;
        if (parsed === null) {
          toast.error(message("parseUnavailable"));
          return;
        }
        downloadBlob(
          new Blob([parsed], { type: "text/plain;charset=utf-8" }),
          textFilename(fetched.filename),
        );
      } else {
        const raw = atob(fetched.base64);
        const bytes = Uint8Array.from(raw, (character) =>
          character.charCodeAt(0),
        );
        downloadBlob(
          new Blob([bytes], { type: "application/octet-stream" }),
          fetched.filename,
        );
      }
    } catch (error) {
      toast.error(
        error instanceof Error &&
          ["permissionDenied", "thumbnailExcluded"].includes(error.message)
          ? localizedError(error)
          : message("downloadFailed"),
      );
    } finally {
      setBusyId(null);
    }
  };

  const editorText = draft?.text ?? memo;
  const copy = async () => {
    if (!editorText) return;
    try {
      await navigator.clipboard.writeText(editorText);
      toast.success(message("copySuccess"));
    } catch {
      toast.error(message("copyFailed"));
    }
  };

  const active = !!(state?.enabled && state.allowed && state.granted);
  return (
    <main className="popup">
      <header className="header">
        <a
          href="https://frillab.com"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="FrilLab"
          className="inline-flex items-center"
        >
          <img src="/frilsub.svg" alt="FrilSub" className="h-6 w-auto" />
        </a>
        <div className="flex items-center gap-2">
          <span>{message(active ? "detectionOn" : "detectionOff")}</span>
          <Switch
            aria-label={message("detectionToggle")}
            checked={active}
            disabled={permissionPending || !state?.origin}
            onCheckedChange={(enabled) => void toggleDetection(enabled)}
          />
        </div>
      </header>
      {(__FRILSUB_AI_POC__ || __FRILSUB_STT_POC__) && (
        <section
          aria-label={message("pocTestTools")}
          className="flex flex-col gap-2 rounded-md border border-border p-2"
        >
          <span className="text-xs font-medium text-muted">
            {message("pocTestTools")}
          </span>
          <div className="flex flex-wrap gap-2">
            {__FRILSUB_AI_POC__ && (
              <Button asChild size="sm">
                <a
                  href={chrome.runtime.getURL("ai-poc.html")}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {message("pocAiTest")}
                </a>
              </Button>
            )}
            {__FRILSUB_STT_POC__ && (
              <Button asChild size="sm">
                <a
                  href={chrome.runtime.getURL("stt-poc.html")}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {message("pocSttTest")}
                </a>
              </Button>
            )}
          </div>
        </section>
      )}
      {!state ? (
        <section className="empty-state">{message("loading")}</section>
      ) : !active ? (
        <section className="empty-state">
          <p>{message(state.enabled ? "siteInactive" : "detectionPaused")}</p>
          {!state.crossSiteGranted && <p>{message("activationDisclosure")}</p>}
          {state.enabled && (
            <Button
              variant="ghost"
              size="sm"
              disabled={permissionPending}
              onClick={() => void toggleDetection(false)}
            >
              {message("pauseAll")}
            </Button>
          )}
        </section>
      ) : items.length === 0 ? (
        <section className="empty-state">
          <p>{message("emptyTitle")}</p>
          <p>{message("emptyBody")}</p>
        </section>
      ) : (
        <>
          <span className="text-xs text-muted">
            {message(
              "subtitleCount",
              new Intl.NumberFormat().format(items.length),
            )}
          </span>
          <SubtitleList
            items={items}
            selectedId={selected}
            busyId={busyId}
            onSelect={(entry) => void selectEntry(entry)}
            onDownload={(entry, mode) => void downloadEntry(entry, mode)}
          />
        </>
      )}
      <Separator />
      <SubtitlePreview
        text={editorText}
        loading={loading}
        disabled={!memoReady && !draft}
        maxLength={draft ? MAX_DRAFT_LENGTH : MAX_MEMO_LENGTH}
        onChange={changeText}
        onCopy={() => void copy()}
      />
      <div className="character-count">
        {message(
          "characterCount",
          new Intl.NumberFormat().format(countCodePoints(editorText)),
        )}
      </div>
      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
