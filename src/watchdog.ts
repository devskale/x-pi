/** Fetch-Wachhund für Missions-Läufe: Streaming-Modelle melden sich in Sekunden.
 *
 * Kommt innerhalb von `idleMs` kein Byte mehr vom Gateway (kein erster Token, oder der
 * Strom versiegt mitten in der Antwort), gilt der Aufruf als gewedged und wird abgebrochen —
 * hart, mit Protokollzeile `call_stalled`, statt minutenlang auf nichts zu warten
 * (2026-12-01: ein DeepSeek-Call hing 50 Minuten ohne ein einziges Token).
 * `maxMs` deckelt den ganzen Aufruf. Nur `chat/completions`-Posts werden bewacht.
 */

export type WatchdogOptions = {
  /** Abbruch, solange kein Byte ankommt (Default 60 s). */
  idleMs?: number;
  /** Abbruch des gesamten Aufrufs (Default 600 s). */
  maxMs?: number;
  /** Zeitgeber (testbar). */
  setTimeoutMs?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
  now?: () => number;
  onStall?: (info: { grund: "idle" | "max"; laufe_ms: number }) => void;
};

export const WATCHDOG_DEFAULTS = { idleMs: 60_000, maxMs: 600_000 } as const;

/** fetch wrapper: gibt die (ggf. abgebrochene) Antwort durch; Brüche landen als AbortError beim Aufrufer. */
export function watchdogFetch(fetchImpl: typeof fetch, options: WatchdogOptions = {}): typeof fetch {
  const idleMs = options.idleMs ?? WATCHDOG_DEFAULTS.idleMs;
  const maxMs = options.maxMs ?? WATCHDOG_DEFAULTS.maxMs;
  const setTimer = options.setTimeoutMs ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutFn ?? ((h) => clearTimeout(h as NodeJS.Timeout));
  const now = options.now ?? (() => Date.now());

  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const bewacht = method === "POST" && /\/chat\/completions(\?|$)/.test(url);
    if (!bewacht) return fetchImpl(input, init);

    const controller = new AbortController();
    const start = now();
    let grund: "idle" | "max" | null = null;
    const idle = (): void => {
      clearTimer(idleHandle);
      idleHandle = setTimer(() => stall("idle"), idleMs);
    };
    const stall = (warum: "idle" | "max"): void => {
      if (grund) return;
      grund = warum;
      options.onStall?.({ grund: warum, laufe_ms: now() - start });
      controller.abort();
    };
    let idleHandle: unknown = setTimer(() => stall("idle"), idleMs);
    const maxHandle = setTimer(() => stall("max"), maxMs);
    // Vorhandenes Signal koppeln: bricht der Aufrufer ab, bricht auch der Wachhund ab.
    init?.signal?.addEventListener("abort", () => controller.abort(), { once: true });

    try {
      const res = await fetchImpl(input, { ...init, signal: controller.signal });
      if (!res.ok || !res.body) {
        clearTimer(idleHandle);
        clearTimer(maxHandle);
        return res;
      }
      const reader = res.body.getReader();
      const stream = new ReadableStream<Uint8Array>({
        async pull(chunkController): Promise<void> {
          const { done, value } = await reader.read();
          if (done) {
            clearTimer(idleHandle);
            clearTimer(maxHandle);
            chunkController.close();
            return;
          }
          idle();
          chunkController.enqueue(value);
        },
        cancel(reason): void {
          clearTimer(idleHandle);
          clearTimer(maxHandle);
          void reader.cancel(reason);
        },
      });
      return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (error) {
      clearTimer(idleHandle);
      clearTimer(maxHandle);
      throw error;
    }
  };
}

/** Wachhund global installieren (run.ts); gibt die Restore-Funktion zurück. */
export function installFetchWatchdog(options: WatchdogOptions = {}): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = watchdogFetch(original, options);
  return () => {
    globalThis.fetch = original;
  };
}
