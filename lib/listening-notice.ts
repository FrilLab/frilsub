const ACCEPTED_KEY = "listeningNoticeAccepted";

/** Whether a start was confirmed here after reading the listening notice. */
export async function wasListeningNoticeAccepted(): Promise<boolean> {
  const saved = await chrome.storage.local.get(ACCEPTED_KEY);
  return saved[ACCEPTED_KEY] === true;
}

export async function saveListeningNoticeAccepted(): Promise<void> {
  await chrome.storage.local.set({ [ACCEPTED_KEY]: true });
}
