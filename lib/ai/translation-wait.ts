import type { PopupTranslationPreparationRequest } from "../../types/subtitle";
import {
  resolveTranslationRoute,
  type TranslationRoutePlan,
} from "./translation-route";
import type { ChromeAIGlobalScope } from "./types";

/** A model that another FrilSub page is getting after a click there. */
export interface TranslationPreparation {
  /** 0–1, if Chrome reports it. */
  readonly progress?: number;
}

const POLL_MS = 200;
/** A model that Chrome already has starts in less; that is no download. */
export const QUIET_START_MS = 1_000;

/**
 * Chrome starts a model download only for a page with a fresh click, and shows
 * the model to FrilSub's other pages once it is there. A job therefore waits
 * while the popup gets the model, and goes on by itself. Returns the last plan:
 * it still `requiresDownload` if nobody is getting the model.
 */
export async function awaitPreparedRoute(
  plan: TranslationRoutePlan,
  options: {
    readonly preparation: () => Promise<TranslationPreparation | null>;
    readonly onWaiting?: (preparation: TranslationPreparation) => void;
    readonly signal?: AbortSignal | undefined;
    readonly scope?: ChromeAIGlobalScope | undefined;
    readonly pollMs?: number;
    readonly quietMs?: number;
  },
): Promise<TranslationRoutePlan> {
  let current = plan;
  const since = performance.now();
  const quietMs = options.quietMs ?? QUIET_START_MS;
  while (current.requiresDownload && !options.signal?.aborted) {
    const preparation = await options.preparation();
    if (preparation) {
      if (performance.now() - since >= quietMs) {
        options.onWaiting?.(preparation);
      }
      await new Promise((resolve) =>
        setTimeout(resolve, options.pollMs ?? POLL_MS),
      );
    }
    // Also after the last "no": the model may have arrived just before it.
    current = await resolveTranslationRoute(
      {
        sourceLanguage: current.sourceLanguage,
        targetLanguage: current.targetLanguage,
      },
      options.scope,
    );
    if (!preparation) break;
  }
  return current;
}

/** Asks an open popup. Without one, nobody is getting a model. */
export async function askPopupForPreparation(): Promise<TranslationPreparation | null> {
  const reply = (await chrome.runtime
    .sendMessage({
      type: "POPUP_TRANSLATION_PREPARATION",
    } satisfies PopupTranslationPreparationRequest)
    .catch(() => null)) as { preparing?: boolean; progress?: unknown } | null;
  if (reply?.preparing !== true) return null;
  return typeof reply.progress === "number" && Number.isFinite(reply.progress)
    ? { progress: Math.min(1, Math.max(0, reply.progress)) }
    : {};
}
