import { useCallback, useEffect, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { SubtitleList } from "../../components/subtitle-list";
import { SubtitlePreview } from "../../components/subtitle-preview";
import { Button } from "../../components/ui/button";
import { Separator } from "../../components/ui/separator";
import { Switch } from "../../components/ui/switch";
import { countCodePoints } from "../../lib/subtitles/detector";
import type { SubtitleContent, SubtitleEntry } from "../../types/subtitle";

type Reply<T> = ({ ok: true } & T) | { ok: false; error?: string };
type DetectionState = {
  enabled: boolean;
  allowed: boolean;
  granted: boolean;
  origin: string | null;
  pattern: string | null;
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
      "invalidUrl",
      "subtitleUnavailable",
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
  const [content, setContent] = useState<SubtitleContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [state, setState] = useState<DetectionState | null>(null);
  const [permissionPending, setPermissionPending] = useState(false);
  const [hasCrossSitePermission, setHasCrossSitePermission] = useState(false);
  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const refreshRequestId = useRef(0);

  const clearPreview = useCallback(() => {
    accessRevision.current += 1;
    selectionRequestId.current += 1;
    selectedRef.current = null;
    setSelected(null);
    setContent(null);
    setItems([]);
    setLoading(false);
    setBusyId(null);
  }, []);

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

  const syncCrossSite = useCallback(async () => {
    setHasCrossSitePermission(
      await chrome.permissions.contains({
        origins: ["http://*/*", "https://*/*"],
      }),
    );
  }, []);

  useEffect(() => {
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => {
        const id = tabs[0]?.id;
        if (id !== undefined) setTabId(id);
      })
      .catch(() => undefined);
    void syncCrossSite().catch(() => undefined);
  }, [syncCrossSite]);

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
    const onAdded = () => {
      void syncCrossSite().catch(() => undefined);
      update();
    };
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
  }, [clearPreview, refresh, syncCrossSite, tabId]);

  const toggleDetection = async (enabled: boolean) => {
    if (tabId === null) return;
    setPermissionPending(true);
    if (!enabled) clearPreview();
    try {
      const response = (await chrome.runtime.sendMessage({
        type: "SET_ENABLED",
        tabId,
        enabled,
      })) as Reply<DetectionState>;
      if (!response.ok) throw new Error("requestFailed");
      await refresh(tabId);
    } catch {
      toast.error(message("requestFailed"));
    } finally {
      setPermissionPending(false);
    }
  };

  const requestPagePermission = async () => {
    if (tabId === null || !state?.pattern || !state.origin) return;
    setPermissionPending(true);
    try {
      // The current state was checked with permissions.contains in background.
      // Request only if not granted, directly within this user gesture.
      const granted =
        state.granted ||
        (await chrome.permissions.request({ origins: [state.pattern] }));
      if (!granted) throw new Error("permissionDenied");
      const response = (await chrome.runtime.sendMessage({
        type: "ENABLE_SITE",
        tabId,
        origin: state.origin,
      })) as Reply<DetectionState>;
      if (!response.ok) throw new Error("permissionDenied");
      await refresh(tabId);
    } catch (error) {
      toast.error(localizedError(error));
    } finally {
      setPermissionPending(false);
    }
  };

  const requestCrossSitePermission = async () => {
    if (tabId === null || hasCrossSitePermission) return;
    setPermissionPending(true);
    try {
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      if (!granted) toast.error(message("crossSitePermissionDenied"));
      await syncCrossSite();
      await refresh(tabId);
    } catch {
      toast.error(message("permissionUnavailable"));
    } finally {
      setPermissionPending(false);
    }
  };

  const fetchEntry = async (entry: SubtitleEntry): Promise<SubtitleContent> => {
    // Background checks both previously granted origins; no extra prompt here.
    const response = (await chrome.runtime.sendMessage({
      type: "GET_CONTENT",
      tabId,
      id: entry.id,
    })) as Reply<{ content: SubtitleContent }>;
    if (!response.ok) throw new Error(response.error ?? "requestFailed");
    return response.content;
  };

  const selectEntry = async (entry: SubtitleEntry) => {
    if (selected === entry.id && content) return;
    const requestId = ++selectionRequestId.current;
    selectedRef.current = entry.id;
    setSelected(entry.id);
    setContent(null);
    setLoading(true);
    try {
      const fetched = await fetchEntry(entry);
      if (requestId === selectionRequestId.current) setContent(fetched);
    } catch (error) {
      if (requestId === selectionRequestId.current)
        toast.error(localizedError(error));
    } finally {
      if (requestId === selectionRequestId.current) setLoading(false);
    }
  };

  const downloadEntry = async (entry: SubtitleEntry) => {
    if (tabId === null) return;
    setBusyId(entry.id);
    const revision = accessRevision.current;
    try {
      const fetched = await fetchEntry(entry);
      if (revision !== accessRevision.current) return;
      const raw = atob(fetched.base64);
      const bytes = Uint8Array.from(raw, (character) =>
        character.charCodeAt(0),
      );
      const blob = new Blob([bytes], {
        type: fetched.contentType || "application/octet-stream",
      });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fetched.filename;
      anchor.style.display = "none";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    } catch (error) {
      toast.error(
        error instanceof Error && error.message === "permissionDenied"
          ? message("permissionDenied")
          : message("downloadFailed"),
      );
    } finally {
      setBusyId(null);
    }
  };

  const copy = async () => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content.text);
      toast.success(message("copySuccess"));
    } catch {
      toast.error(message("copyFailed"));
    }
  };

  return (
    <main className="popup">
      <header className="header">
        <strong>FrilSub</strong>
        <div className="flex items-center gap-2">
          <span>
            {message(state?.enabled ? "detectionOn" : "detectionOff")}
          </span>
          <Switch
            aria-label={message("detectionToggle")}
            checked={state?.enabled ?? false}
            disabled={permissionPending || !state}
            onCheckedChange={(enabled) => void toggleDetection(enabled)}
          />
        </div>
      </header>
      {!state ? (
        <section className="empty-state">{message("loading")}</section>
      ) : !state.enabled ? (
        <section className="empty-state">
          <p>{message("detectionPaused")}</p>
        </section>
      ) : !state.allowed || !state.granted ? (
        <section className="permission-state">
          <p>{message("permissionRequired")}</p>
          <Button
            size="sm"
            disabled={permissionPending || !state.pattern}
            onClick={() => void requestPagePermission()}
          >
            {message(state.granted ? "enableSite" : "grantPermission")}
          </Button>
        </section>
      ) : items.length === 0 ? (
        <section className="empty-state">
          <p>{message("emptyTitle")}</p>
          <p>{message("emptyBody")}</p>
          {!hasCrossSitePermission && (
            <div className="permission-state">
              <p>{message("crossSitePermissionInfo")}</p>
              <Button
                size="sm"
                variant="ghost"
                disabled={permissionPending || !state.pattern}
                onClick={() => void requestCrossSitePermission()}
              >
                {message("crossSitePermission")}
              </Button>
            </div>
          )}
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
            onDownload={(entry) => void downloadEntry(entry)}
          />
          <Separator />
          <SubtitlePreview
            text={content?.text ?? ""}
            loading={loading}
            onCopy={() => void copy()}
          />
          <div className="character-count">
            {message(
              "characterCount",
              new Intl.NumberFormat().format(
                countCodePoints(content?.text ?? ""),
              ),
            )}
          </div>
        </>
      )}
      <Toaster position="bottom-center" closeButton={false} duration={2400} />
    </main>
  );
}
