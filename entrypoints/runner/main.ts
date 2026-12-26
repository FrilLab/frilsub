import { requestTabStreamId } from "../../lib/audio/tab-audio";
import { startRunner } from "../../lib/runner/engine";
import { formatProgressText, type RunnerTaskView } from "../../lib/runner/host";
import { setBackgroundSpeed } from "../../lib/stt/background-speed";
import {
  getUiLanguage,
  initializeUiLocale,
  uiMessage,
  watchUiLocale,
} from "../../lib/ui-locale";
import type { RunnerRuntimeMessage } from "../../types/subtitle";

// The place for jobs before Chrome 116. Later versions use entrypoints/offscreen.

const msg = (key: string) => uiMessage(key) || key;
const send = (message: RunnerRuntimeMessage) =>
  void chrome.runtime.sendMessage(message).catch(() => undefined);

const ownTabId = async () => (await chrome.tabs.getCurrent())?.id;

let renderedCards = "";
let lastRender: (() => void) | undefined;
const statusElements = new Map<string, HTMLElement>();

function button(label: string, onClick: () => void, primary = false) {
  const element = document.createElement("button");
  element.type = "button";
  if (primary) element.className = "primary";
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

function render(
  tasks: readonly RunnerTaskView[],
  cancel: (task: RunnerTaskView) => void,
) {
  lastRender = () => render(tasks, cancel);
  setBackgroundSpeed(tasks.length > 0);
  // Progress arrives several times a second. Rebuild only when the cards change
  // so a button is never replaced in the middle of a click.
  const cards = JSON.stringify(
    tasks.map((task) => [task.jobId, task.label, task.pendingConsent?.prompt]),
  );
  for (const task of tasks) {
    const status = statusElements.get(task.jobId);
    if (status) status.textContent = formatProgressText(task.status);
  }
  if (cards === renderedCards) return;
  renderedCards = cards;
  statusElements.clear();

  const subtitleEl = document.getElementById("runner-subtitle");
  const listEl = document.getElementById("runner-tasks");
  if (!subtitleEl || !listEl) return;
  subtitleEl.textContent =
    tasks.length > 0 ? msg("runnerActiveSubtitle") : msg("runnerIdleSubtitle");
  listEl.textContent = "";

  for (const task of tasks) {
    const card = document.createElement("div");
    card.className = "task";
    const consent = task.pendingConsent;

    const text = document.createElement("p");
    text.className = "task-text";
    text.textContent = formatProgressText(consent?.prompt ?? task.label);

    const meta = document.createElement("p");
    meta.className = "task-meta";
    meta.textContent = formatProgressText(task.status);
    statusElements.set(task.jobId, meta);

    const actions = document.createElement("div");
    actions.className = "actions";
    if (consent) {
      const answer = (act: () => void) => () => {
        // Runs inside the click, so Chrome allows a model download.
        act();
        send({ type: "RUNNER_CONSENT_ANSWERED", tabId: task.tabId });
      };
      actions.append(
        button(msg(consent.buttonKey), answer(consent.onConfirm), true),
        button(msg("cancelAi"), answer(consent.onCancel)),
      );
    } else {
      actions.append(button(msg("cancelAi"), () => cancel(task)));
    }
    card.append(text, meta, actions);
    listEl.append(card);
  }
}

void initializeUiLocale().then(() => {
  document.documentElement.lang = getUiLanguage();
  watchUiLocale(() => {
    document.documentElement.lang = getUiLanguage();
    renderedCards = "";
    lastRender?.();
  });
  startRunner({
    render,
    ownTabId,
    // These versions give the ID only to the page that will use it.
    getTabStreamId: async ({ tabId }) =>
      requestTabStreamId(tabId, await ownTabId()),
    close: () => send({ type: "RUNNER_IDLE_CLOSE" }),
  });
});
