import { useCallback, useEffect, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { SubtitleList } from "../../components/subtitle-list";
import { SubtitlePreview } from "../../components/subtitle-preview";
import { Button } from "../../components/ui/button";
import { Separator } from "../../components/ui/separator";
import { originPattern } from "../../lib/permissions";
import { countCodePoints } from "../../lib/subtitles/detector";
import type { SubtitleContent, SubtitleEntry } from "../../types/subtitle";

type Reply<T> = ({ ok: true } & T) | { ok: false; error?: string };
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
  const [hasPermission, setHasPermission] = useState(false);
  const [permissionPending, setPermissionPending] = useState(false);
  const [tabOrigin, setTabOrigin] = useState<string | null>(null);
  const [hasCrossSitePermission, setHasCrossSitePermission] = useState(false);
  const selectionRequestId = useRef(0);
  const accessRevision = useRef(0);

  const refresh = useCallback(
    async (id: number) => {
      const revision = accessRevision.current;
      const response = (await chrome.runtime.sendMessage({
        type: "GET_SUBTITLES",
        tabId: id,
      })) as Reply<{ subtitles: SubtitleEntry[] }>;
      if (!response.ok || revision !== accessRevision.current) return;
      setItems(response.subtitles);
      if (
        selected &&
        !response.subtitles.some((item) => item.id === selected)
      ) {
        accessRevision.current += 1;
        selectionRequestId.current += 1;
        setSelected(null);
        setContent(null);
        setLoading(false);
      }
    },
    [selected],
  );

  useEffect(() => {
    void chrome.tabs
      .query({ active: true, currentWindow: true })
      .then(async (tabs) => {
        const id = tabs[0]?.id;
        if (id === undefined) return;
        setTabId(id);
        setTabOrigin(originPattern(tabs[0]?.url) ?? null);
        const permission = (await chrome.runtime.sendMessage({
          type: "GET_PERMISSION",
          tabId: id,
        })) as Reply<{ granted: boolean }>;
        setHasPermission(permission.ok && permission.granted);
        setHasCrossSitePermission(
          await chrome.permissions.contains({
            origins: ["http://*/*", "https://*/*"],
          }),
        );
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (tabId !== null) void refresh(tabId).catch(() => undefined);
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
    ) => {
      if (tabId === null || !changes[`tab:${tabId}`]) return;
      void refresh(tabId).catch(() => undefined);
    };
    const onMessage = (msg: unknown) => {
      if (
        msg &&
        typeof msg === "object" &&
        "type" in msg &&
        msg.type === "SUBTITLE_ADDED" &&
        "tabId" in msg &&
        msg.tabId === tabId &&
        tabId !== null
      )
        void refresh(tabId).catch(() => undefined);
    };
    const onNavigation = (
      id: number,
      change: { status?: string; url?: string },
    ) => {
      if (id !== tabId || (change.status !== "loading" && !change.url)) return;
      accessRevision.current += 1;
      selectionRequestId.current += 1;
      setItems([]);
      setSelected(null);
      setContent(null);
      setLoading(false);
      setBusyId(null);
    };
    chrome.tabs.onUpdated.addListener(onNavigation);
    chrome.storage.onChanged.addListener(onChanged);
    chrome.runtime.onMessage.addListener(onMessage);
    return () => {
      chrome.tabs.onUpdated.removeListener(onNavigation);
      chrome.storage.onChanged.removeListener(onChanged);
      chrome.runtime.onMessage.removeListener(onMessage);
    };
  }, [refresh, tabId]);

  useEffect(() => {
    const syncPermissions = () => {
      void Promise.all([
        tabOrigin
          ? chrome.permissions.contains({ origins: [tabOrigin] })
          : Promise.resolve(false),
        chrome.permissions.contains({
          origins: ["http://*/*", "https://*/*"],
        }),
      ]).then(([pageAccess, crossSiteAccess]) => {
        setHasPermission(pageAccess);
        setHasCrossSitePermission(crossSiteAccess);
      });
    };
    chrome.permissions.onAdded.addListener(syncPermissions);
    const onRemoved = () => {
      accessRevision.current += 1;
      selectionRequestId.current += 1;
      setSelected(null);
      setContent(null);
      setItems([]);
      setLoading(false);
      setBusyId(null);
      syncPermissions();
    };
    chrome.permissions.onRemoved.addListener(onRemoved);
    return () => {
      chrome.permissions.onAdded.removeListener(syncPermissions);
      chrome.permissions.onRemoved.removeListener(onRemoved);
    };
  }, [tabOrigin]);

  const requestPagePermission = async () => {
    if (tabId === null || !tabOrigin) return;
    setPermissionPending(true);
    try {
      const granted = await chrome.permissions.request({
        origins: [tabOrigin],
      });
      setHasPermission(granted);
      if (granted) {
        await chrome.runtime.sendMessage({ type: "GET_PERMISSION", tabId });
        await refresh(tabId);
      }
      if (!granted) toast.error(message("permissionDenied"));
    } catch {
      toast.error(message("permissionUnavailable"));
    } finally {
      setPermissionPending(false);
    }
  };

  const requestCrossSitePermission = async () => {
    setPermissionPending(true);
    try {
      const granted = await chrome.permissions.request({
        origins: ["http://*/*", "https://*/*"],
      });
      setHasCrossSitePermission(granted);
      if (granted) {
        setHasPermission(true);
        if (tabId !== null) {
          await chrome.runtime.sendMessage({ type: "GET_PERMISSION", tabId });
          await refresh(tabId);
        }
      } else {
        toast.error(message("crossSitePermissionDenied"));
      }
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
        <span>
          {message(
            "subtitleCount",
            new Intl.NumberFormat().format(items.length),
          )}
        </span>
      </header>
      {!hasPermission ? (
        <section className="permission-state">
          <p>{message("permissionRequired")}</p>
          <Button
            size="sm"
            disabled={permissionPending || !tabOrigin}
            onClick={() => void requestPagePermission()}
          >
            {permissionPending
              ? message("loading")
              : message("grantPermission")}
          </Button>
          {!hasCrossSitePermission && (
            <>
              <p>{message("crossSitePermissionInfo")}</p>
              <Button
                size="sm"
                variant="ghost"
                disabled={permissionPending || !tabOrigin}
                onClick={() => void requestCrossSitePermission()}
              >
                {message("crossSitePermission")}
              </Button>
            </>
          )}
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
                disabled={permissionPending || !tabOrigin}
                onClick={() => void requestCrossSitePermission()}
              >
                {message("crossSitePermission")}
              </Button>
            </div>
          )}
        </section>
      ) : (
        <>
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
