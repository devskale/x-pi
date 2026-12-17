/** Abschluss-Werkzeug: Das Modell füllt die Felder des Berichts, statt JSON zu tippen.
 *  Ein Anführungszeichen mitten in einem Stempeltext machte den getippten Bericht unlesbar, und das Modell
 *  konnte ihn auch auf Nachfrage nicht ausbessern (firmen_auskunft, 2026-12-17). Die Felder stehen als
 *  JSON-Schema in der Missions-Konfig (`bericht.schema`); run.ts liest den Maschinen-Bericht. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

import { validiereBericht } from "../bericht.js";
import type { Mission } from "../missionen/registry.js";
import { emit } from "../protokoll.js";

export const BERICHT_WERKZEUG = "bericht_abgeben";

export function berichtTool(mission: Mission) {
  return (pi: ExtensionAPI): void => {
    pi.registerTool({
      name: BERICHT_WERKZEUG,
      label: "Bericht abgeben",
      description: "Schließt die Mission ab: EIN Aufruf mit allen Feldern des Berichts. Danach keine Nachricht und kein weiteres Werkzeug.",
      parameters: Type.Unsafe<Record<string, unknown>>(mission.bericht.schema!),
      execute: async (_id, params) => {
        const { ok, fehler } = validiereBericht(JSON.stringify(params), mission);
        emit({ t: "tool_call", name: BERICHT_WERKZEUG });
        emit({ t: "tool_result", name: BERICHT_WERKZEUG, ok, fehler });
        if (ok) (globalThis as Record<string, unknown>).__xpi_maschinen_ergebnis = params;
        return { content: [{ type: "text" as const, text: JSON.stringify({ ok, fehler }) }], details: {} };
      },
    });
  };
}
