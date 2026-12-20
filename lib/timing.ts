const PREFIX = "frilsub:";

/**
 * Local timing entries for DevTools' Performance panel. They hold a stage name
 * and a duration only, stay in this page and are never stored or sent.
 */
export async function timed<T>(
  stage: string,
  work: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    try {
      performance.measure(`${PREFIX}${stage}`, { start });
    } catch {
      // Timing must never affect the work itself.
    }
  }
}

/** Drops the previous job's entries so a long session does not collect them. */
export function clearTimings(): void {
  for (const entry of performance.getEntriesByType("measure")) {
    if (entry.name.startsWith(PREFIX)) performance.clearMeasures(entry.name);
  }
}
