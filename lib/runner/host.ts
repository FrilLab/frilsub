import type { RunnerProgressText } from "../../types/subtitle";
import { uiMessage } from "../ui-locale";

/** Named connection that tells the service worker the engine is still alive. */
export const RUNNER_PORT = "runner";

export interface RunnerConsent {
  readonly kind: "stt" | "translation";
  readonly prompt: RunnerProgressText;
  readonly buttonKey: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export interface RunnerTaskView {
  readonly tabId: number;
  readonly jobId: string;
  readonly label: RunnerProgressText;
  readonly status: RunnerProgressText;
  readonly pendingConsent?: RunnerConsent | undefined;
}

/**
 * What differs between the places the engine runs in: an offscreen document on
 * Chrome 116 and later, an extension tab before that. An offscreen document has
 * no Chrome API but `runtime`, so the engine asks the service worker for the rest.
 */
export interface RunnerHost {
  /** Called on every change, several times a second. */
  render?(
    tasks: readonly RunnerTaskView[],
    cancel: (task: RunnerTaskView) => void,
  ): void;
  /** ID for hearing the tab of this job. Rejects with Chrome's reason. */
  getTabStreamId(job: {
    readonly tabId: number;
    readonly jobId: string;
  }): Promise<string>;
  /** Only an extension tab has one. */
  ownTabId?(): Promise<number | undefined>;
  /** No job has run for a while. */
  close(): void;
}

/** Localizes job text. Needs `chrome.i18n`, so not for offscreen documents. */
export function formatProgressText({
  key,
  sub,
  detail,
}: RunnerProgressText): string {
  const label = key ? uiMessage(key, sub) || key : "";
  return [label, detail].filter(Boolean).join(" · ");
}
