import {
  type PrepareRouteTranslatorResult,
  prepareRouteTranslator,
  type ReusableRouteTranslator,
  type TranslationRoutePlan,
} from "./translation-route";
import type { CapabilityStatus, ChromeAIGlobalScope } from "./types";

interface PooledEntry {
  readonly key: string;
  readonly translator: ReusableRouteTranslator;
  lastUsedAt: number;
  inUse: boolean;
}

export const DEFAULT_MAX_POOLED_TRANSLATORS = 2;
export const DEFAULT_POOL_IDLE_TTL_MS = 120_000;

/**
 * Bounded, idle-expiring pool of initialized `ReusableRouteTranslator`
 * sessions. Avoids tearing down and recreating Chrome Translator models when
 * users switch between cached/uncached target languages, retry failed cues, or
 * translate consecutive videos—while strictly bounding memory to at most 2
 * active pairs and automatically releasing idle models.
 */
export class TranslatorSessionPool {
  private readonly entries = new Map<string, PooledEntry>();
  private readonly maxEntries: number;
  private readonly idleTtlMs: number;
  private hits = 0;
  private misses = 0;

  constructor(options?: { maxEntries?: number; idleTtlMs?: number }) {
    this.maxEntries = Math.max(
      1,
      options?.maxEntries ?? DEFAULT_MAX_POOLED_TRANSLATORS,
    );
    this.idleTtlMs = Math.max(
      5_000,
      options?.idleTtlMs ?? DEFAULT_POOL_IDLE_TTL_MS,
    );
  }

  private keyFor(plan: TranslationRoutePlan): string {
    return `${plan.sourceLanguage}->${plan.targetLanguage}:${plan.kind}`;
  }

  pruneExpired(now = Date.now()): void {
    for (const [key, entry] of Array.from(this.entries.entries())) {
      if (!entry.inUse && now - entry.lastUsedAt >= this.idleTtlMs) {
        this.entries.delete(key);
        entry.translator.destroy();
      }
    }
  }

  private evictIfNeeded(): void {
    while (this.entries.size >= this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestTime = Number.POSITIVE_INFINITY;
      for (const [key, entry] of this.entries.entries()) {
        if (!entry.inUse && entry.lastUsedAt < oldestTime) {
          oldestTime = entry.lastUsedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      evicted?.translator.destroy();
    }
  }

  async acquire(
    plan: TranslationRoutePlan,
    options: {
      readonly signal?: AbortSignal;
      readonly scope?: ChromeAIGlobalScope;
      readonly allowDownload?: boolean;
      readonly onStateChange?: (status: CapabilityStatus) => void;
    } = {},
  ): Promise<PrepareRouteTranslatorResult> {
    this.pruneExpired();
    const key = this.keyFor(plan);
    const existing = this.entries.get(key);
    if (existing && !existing.inUse) {
      existing.inUse = true;
      existing.lastUsedAt = Date.now();
      this.hits += 1;
      return {
        ok: true,
        translator: this.wrapPooled(existing),
      };
    }

    this.misses += 1;
    // Chrome also ends a finished session when the signal it was created with
    // aborts. A job may cancel its preparation, but not a session that the next
    // job is going to reuse.
    const { signal } = options;
    const preparing = new AbortController();
    const cancel = () => preparing.abort(signal?.reason);
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    const prepared = await prepareRouteTranslator(plan, {
      ...options,
      signal: preparing.signal,
    }).finally(() => signal?.removeEventListener("abort", cancel));
    if (!prepared.ok) return prepared;

    this.evictIfNeeded();
    const entry: PooledEntry = {
      key,
      translator: prepared.translator,
      lastUsedAt: Date.now(),
      inUse: true,
    };
    this.entries.set(key, entry);
    return {
      ok: true,
      translator: this.wrapPooled(entry),
    };
  }

  private wrapPooled(entry: PooledEntry): ReusableRouteTranslator {
    const inner = entry.translator;
    let broken = false;
    return {
      routeKind: inner.routeKind,
      sourceLanguage: inner.sourceLanguage,
      targetLanguage: inner.targetLanguage,
      translateText: async (input, signal) => {
        try {
          const result = await inner.translateText(input, signal);
          broken = false;
          return result;
        } catch (error) {
          if (!signal.aborted) broken = true;
          throw error;
        }
      },
      destroy: () => {
        entry.inUse = false;
        entry.lastUsedAt = Date.now();
        // One that failed last may be dead; a retry gets a new one.
        if (broken && this.entries.get(entry.key) === entry) {
          this.entries.delete(entry.key);
        }
        // If entry was evicted while in use, destroy it now.
        if (this.entries.get(entry.key) !== entry) {
          inner.destroy();
        }
      },
    };
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      try {
        entry.translator.destroy();
      } catch {
        // Ignore secondary cleanup errors.
      }
    }
    this.entries.clear();
  }

  get stats(): {
    readonly size: number;
    readonly hits: number;
    readonly misses: number;
  } {
    return { size: this.entries.size, hits: this.hits, misses: this.misses };
  }
}
