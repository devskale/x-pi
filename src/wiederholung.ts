/** Schleifensperre für Werkzeugaufrufe: Ruft das Modell dasselbe Werkzeug mit denselben Parametern öfter als erlaubt auf,
 * läuft der Aufruf nicht mehr. Das Modell bekommt stattdessen die Anweisung, mit dem bisherigen Stand abzuschließen
 * (P3-Vorfall 2026-11-03: Blind-Retry von fn_ermitteln bis zum Zeitlimit; 2026-12-17: 32 Fehlaufrufe in 240 s).
 *
 * Gilt für jedes Werkzeug jeder Mission an einer Stelle: um die Registrierung gelegt, nicht in die einzelnen Werkzeuge.
 * Ein geänderter Parameter ist ein neuer Aufruf (Suchen mit umformulierter Frage bleibt erlaubt).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { emit } from "./protokoll.js";

export type Sperre = {
  /** Wie oft derselbe Aufruf laufen darf; der nächste wird gesperrt. */
  erlaubt: number;
  /** Je gesperrtem Aufruf: Werkzeug und wievielter gesperrter Aufruf im Lauf. */
  beiSperre?: (werkzeug: string, gesperrt: number) => void;
};

/** Reihenfolge der Schlüssel egal: {a,b} und {b,a} sind derselbe Aufruf. */
export function aufrufSchluessel(name: string, params: unknown): string {
  const ordne = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(ordne)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, w]) => [k, ordne(w)]))
      : v;
  return `${name}\u0000${JSON.stringify(ordne(params ?? null))}`;
}

export const sperrText = (werkzeug: string, mal: number): string =>
  `Gesperrt: ${werkzeug} lief schon ${mal}-mal mit genau diesen Parametern, das Ergebnis ändert sich nicht. ` +
  "Wiederhole den Aufruf nicht. Schließ jetzt mit dem ab, was du hast, und nenne offene Punkte als Unsicherheit.";

/** Legt die Sperre um alle Werkzeuge, die die Fabriken registrieren. Ein Zähler je Lauf, geteilt über alle Fabriken. */
export function mitSchleifensperre(fabriken: ((pi: ExtensionAPI) => void)[], sperre: Sperre): ((pi: ExtensionAPI) => void)[] {
  const gezaehlt = new Map<string, number>();
  let gesperrt = 0;
  return fabriken.map((fabrik) => (pi: ExtensionAPI) => {
    const umhuellt = new Proxy(pi, {
      get(ziel, schluessel, empfaenger) {
        if (schluessel !== "registerTool") return Reflect.get(ziel, schluessel, empfaenger);
        return (tool: any) => ziel.registerTool({
          ...tool,
          execute: async (id: string, params: unknown, ...rest: unknown[]) => {
            const k = aufrufSchluessel(tool.name, params);
            const mal = (gezaehlt.get(k) ?? 0) + 1;
            gezaehlt.set(k, mal);
            if (mal > sperre.erlaubt) {
              gesperrt += 1;
              emit({ t: "error", code: "aufruf_wiederholt", werkzeug: tool.name, mal, gesperrt });
              sperre.beiSperre?.(tool.name, gesperrt);
              return { content: [{ type: "text", text: sperrText(tool.name, mal - 1) }], details: {} };
            }
            return tool.execute(id, params, ...rest);
          },
        });
      },
    });
    fabrik(umhuellt);
  });
}
