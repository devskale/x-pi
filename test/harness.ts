/** Test-Werkzeuge (domain-frei, in x-pi wiederverwendbar): EINE Definition je Baustein.
 *
 *  - `fakePi()`      — Tool-Definitionen fangen statt registrieren (Extension-Factories testen).
 *  - `execTool()`    — ein Tool per Namen ausführen, geparstes JSON zurück.
 *  - `clock()`       — kontrollierte Uhr: Timer + fetch so, dass keine Tests echten Zeitablauf
 *                      brauchen; `vor(ms)` rückt vor und feuert Fällige in Reihenfolge.
 *  - `streamGateway()` — Fake-OpenAI-Gateway: antwortet mit SSE-Chunks nach Zeitplan (auf der
 *                      Test-Uhr), bricht auf `signal.abort` ab — für Fetch-/Stream-Tests.
 *  - `delay(ms)`     — Promise-Marker für die ECHTE Zeit (kurz: ~5–30 ms), wo Tests asynchrone
 *                      Läufe brauchen.
 *
 * Keine Ad-hoc-Fakes mehr in Testdateien — jeder Baustein hat EINE Quelle.
 */

import assert from "node:assert/strict";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

// ── Werkzeuge ────────────────────────────────────────────────────────────────

export type ErfassteTools = ToolDefinition[];

/** Tool-Definitionen einer Extension-Factory fangen (Fake-pi). */
export function fakePi(factory: (pi: ExtensionAPI) => void): ErfassteTools {
  const defs: ToolDefinition[] = [];
  factory({ registerTool: (d: ToolDefinition) => defs.push(d) } as unknown as ExtensionAPI);
  return defs;
}

/** Ein erfasstes Tool per Namen ausführen; `content[0].text` als JSON parsen. */
export async function execTool(defs: ErfassteTools, name: string, params: unknown): Promise<any> {
  const def = defs.find((d) => d.name === name);
  assert.ok(def, `Tool ${name} registriert (${defs.map((d) => d.name).join(", ")})`);
  const res = await def.execute("test-id", params, undefined, undefined, {} as any);
  const first = (res as any).content?.[0];
  return typeof first?.text === "string" ? JSON.parse(first.text) : res;
}

// ── Uhr + Stream-Gateway ─────────────────────────────────────────────────────

type Timer = { fällig: number; fn: () => void; aktiv: boolean };

export type TestUhr = {
  /** Chronos: rückt die Uhr um `ms` vor und feuert alle Fälligen (in Fälligkeitsreihenfolge). */
  vor(ms: number): void;
  /** Makro-Task-Marker abwarten (echte Event-Loop-Runden, ohne echte Zeit). */
  drain(runden?: number): Promise<void>;
  setTimeoutMs: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn: (handle: unknown) => void;
  now(): number;
};

export function clock(): TestUhr {
  let jetzt = 0;
  const timer: Timer[] = [];
  const setTimer = (fn: () => void, ms: number): unknown => {
    const t: Timer = { fällig: jetzt + ms, fn, aktiv: true };
    timer.push(t);
    return t;
  };
  const clear = (handle: unknown): void => {
    if (handle) (handle as Timer).aktiv = false;
  };
  const drain = async (runden = 10): Promise<void> => {
    for (let i = 0; i < runden; i++) await new Promise((r) => setImmediate(r));
  };
  return {
    vor(ms: number): void {
      jetzt += ms;
      const fällig = timer.filter((t) => t.aktiv && t.fällig <= jetzt).sort((a, b) => a.fällig - b.fällig);
      for (const t of fällig) {
        t.aktiv = false;
        t.fn();
      }
    },
    drain,
    setTimeoutMs: setTimer,
    clearTimeoutFn: clear,
    now: () => jetzt,
  };
}

/** Echte kurze Wartezeit für asynchrone Tests (kein Timer-Mock nötig). */
export const delay = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

export type ChunkPlan = Array<[ms: number, text: string]>;

/**
 * Fake-OpenAI-Gateway: `chat/completions`-Posts bekommen einen SSE-Stream, dessen Chunks
 * `plan` (Zeitpunkte in ms) folgen; danach schweigt der Strom. `signal.abort` bricht ihn ab
 * (AbortError beim Leser). Andere URLs antworten mit `plain` (Default „ok“).
 */
export function streamGateway(plan: ChunkPlan, plain = "ok"): typeof globalThis.fetch {
  return (async (_input: unknown, init?: RequestInit) => {
    const signal = init?.signal ?? null;
    const stream = new ReadableStream<Uint8Array>({
      start(controller): void {
        signal?.addEventListener(
          "abort",
          () => controller.error(new DOMException("aborted", "AbortError")),
          { once: true }
        );
        for (const [ms, text] of plan) {
          setTimeout(() => {
            try {
              controller.enqueue(new TextEncoder().encode(text));
            } catch {
              /* Strom schon abgebrochen */
            }
          }, ms);
        }
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof globalThis.fetch;
}