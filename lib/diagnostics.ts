/**
 * Measurements for development. They exist only in a build made with
 * `pnpm build:diagnostics`; in every other build `diagnose` does nothing and is
 * removed. Events stay in the memory of the page that records them.
 */
export const DIAGNOSTICS = import.meta.env.MODE === "diagnostics";

const MAX_EVENTS = 5_000;

type Value = number | boolean | string | null | undefined;

interface DiagnosticEvent {
  readonly at: number;
  readonly event: string;
  readonly [key: string]: Value;
}

/** Keeps addresses and text out, whatever a caller passes by mistake. */
function safe(value: Value): Value {
  return typeof value === "string" && !/^[\w.:-]{0,64}$/.test(value)
    ? "(left out)"
    : value;
}

/** Records IDs, media times in milliseconds and durations, never content. */
export function diagnose(
  event: string,
  data: () => Readonly<Record<string, Value>>,
): void {
  if (!DIAGNOSTICS) return;
  const scope = globalThis as typeof globalThis & {
    __frilsubDiagnostics?: DiagnosticEvent[];
  };
  scope.__frilsubDiagnostics ??= [];
  const events = scope.__frilsubDiagnostics;
  events.push({
    ...Object.fromEntries(
      Object.entries(data()).map(([key, value]) => [key, safe(value)]),
    ),
    at: Date.now(),
    event,
  });
  if (events.length > MAX_EVENTS) events.splice(0, MAX_EVENTS / 2);
}
