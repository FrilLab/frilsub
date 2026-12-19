import { startRunner } from "../../lib/runner/engine";
import type { RunnerRuntimeMessage } from "../../types/subtitle";

startRunner({
  async getTabStreamId({ tabId, jobId }) {
    const reply = (await chrome.runtime.sendMessage({
      type: "RUNNER_GET_STREAM_ID",
      tabId,
      jobId,
    } satisfies RunnerRuntimeMessage)) as {
      ok?: boolean;
      streamId?: string;
      error?: string;
    } | null;
    if (!reply?.ok || !reply.streamId) throw new Error(reply?.error);
    return reply.streamId;
  },
  close: () => window.close(),
});
