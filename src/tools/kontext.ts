/** Kontext-Tools (read-only) — projekt.json / audit.json meta / Sidecars.
 * Pfad-Sicherheit: keine '..'-Segmente, nur exakte Pfade unterhalb der
 * Projekt-/Bieter-Dirs. Phase 2 fügt das (einzige) Schreib-Tool hinzu. */

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { emit } from "../protokoll.js";
import { fnErmitteln, safeExecute } from "../toolpacks/firmenbuch.js";
import { dokumentFenster, leseDokument } from "./dokument.js";

import type { FbPiKonfig } from "../konfig.js";

function safe(part: string): string | null {
  if (!part || part.includes("..") || part.includes("/") || part.includes("\\")) return null;
  return part;
}

function readJson(file: string): Record<string, unknown> | { error: string } {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    return { error: `nicht lesbar: ${path.basename(file)} (${String(err).slice(0, 80)})` };
  }
}

export function kontextTools(cfg: FbPiKonfig): (pi: ExtensionAPI) => void {
  const OFS_BASE = cfg.tools.kontext.ofsBase;
  return (pi: ExtensionAPI): void => {
  // ── Mission preis_check (26.10.): Volltext-Best-Read + deterministische Summe ──
  pi.registerTool({
    name: "dok_lesen",
    label: "Dokument-Volltext (Best-Parser)",
    description:
      "Liest den Volltext eines Dokuments (PDF: bester .md-Zwilling in md/ — " +
      "der LÄNGSTE nicht-leere, OCR-fähige Parser gewinnt; .md direkt). " +
      "Verzeichnis: mit bidder B/<bidder>/ (Bieter-Dokument), OHNE bidder A/ (Projekt-/" +
      "Ausschreibungsdokument). Für Tabellen/Preisblätter: Positionen und Preise WÖRTLICH " +
      "übernehmen. Große Sammeldoks (>40k Zeichen): IMMER gepaged (seite_von/seite_bis; " +
      "ohne Seitenmarker: zeichen_von-Fenster à 40k oder zeile_von/zeile_bis) — nie als Ein-Blob. " +
      "mit_zeilennummern: jede Zeile als `L<n> | Text` (1-basiert, gilt für das GANZE Dokument) — " +
      "die Adressenbasis für Verweise auf Textstellen (Mission aab_sektionen).",
    parameters: Type.Object({
      project: Type.String(),
      bidder: Type.Optional(Type.String({ description: "Bieter-Dir unter B/; weglassen für A-Verzeichnis (Ausschreibung)" })),
      datei: Type.String({ description: "Dateiname inkl. Endung (z.B. 2024_11004_AAB_EV.pdf oder x.md)" }),
      seite_von: Type.Optional(Type.Number({ description: "Paging: erste Seite (inkl.), benötigt Seitenmarker" })),
      seite_bis: Type.Optional(Type.Number({ description: "Paging: letzte Seite (inkl.)" })),
      zeichen_von: Type.Optional(Type.Number({ description: "Paging-Fallback ohne Seitenmarker: Fenster ab Zeichen (40k-Fenster)" })),
      zeile_von: Type.Optional(Type.Number({ description: "Zeilenfenster: erste Zeile (inkl., 1-basiert)" })),
      zeile_bis: Type.Optional(Type.Number({ description: "Zeilenfenster: letzte Zeile (inkl.)" })),
      mit_zeilennummern: Type.Optional(Type.Boolean({ description: "Jede Zeile als `L<n> | Text` (Deckel 400 Zeilen ungepagt)" })),
    }),
    execute: async (_id, params) => safeExecute("dok_lesen", async () => {
      emit({ t: "tool_call", name: "dok_lesen", params });
      const doc = leseDokument(OFS_BASE, params);
      const fenster = dokumentFenster(doc, params);
      emit({ t: "tool_result", name: "dok_lesen", ok: true, ...fenster.details, zeichen: fenster.text.length });
      return { content: [{ type: "text", text: fenster.kopf + fenster.text }], details: fenster.details };
    }),
  });

  pi.registerTool({
    name: "summe_berechnen",
    label: "Summe (deterministisch)",
    description:
      "Summiert Zahlen DETERMINISTISCH (Software, kein LLM). Pflicht für " +
      "Preis-Adjudizierungsdaten: der Agent extrahiert Positionspreise als " +
      "Zahlen (DE-Format 1.234,56 → 1234.56), DIESE Summe ist verbindlich.",
    parameters: Type.Object({
      zahlen: Type.Array(Type.Number()),
    }),
    execute: async (_id, params) => safeExecute("summe_berechnen", async () => {
      emit({ t: "tool_call", name: "summe_berechnen", params: { n: params.zahlen.length } });
      const summe = params.zahlen.reduce((a, x) => a + x, 0);
      const out = { summe: Math.round(summe * 100) / 100, anzahl: params.zahlen.length };
      emit({ t: "tool_result", name: "summe_berechnen", ok: true, ...out });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    }),
  });

  pi.registerTool({
    name: "fn_ermitteln",
    label: "FN ermitteln (deterministisch)",
    description:
      "Ermittelt die Firmenbuchnummer DETERMINISTISCH aus job → audit.meta.fn → " +
      "Sidecars (Firmenbuch-Auszüge zuerst). Liefert {fn, quelle, kandidaten?} — " +
      "fn null heißt: unbelegt. NIE eine FN aus Erinnerung behaupten; nutze " +
      "IMMER dieses Tool als FN-Quelle (quelle geht 1:1 in den Bericht).",
    parameters: Type.Object({
      project: Type.String(),
      bidder: Type.String(),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "fn_ermitteln", params });
      const p = safe(params.project);
      const b = safe(params.bidder);
      const out = p && b ? fnErmitteln(p, b, undefined, OFS_BASE) : { fn: null, quelle: "ungültige Namen" };
      emit({ t: "tool_result", name: "fn_ermitteln", ok: out.fn !== null, fn: out.fn, quelle: out.quelle });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  pi.registerTool({
    name: "projekt_lesen",
    label: "Projekt lesen",
    description:
      "Liest projekt.json eines Vergabeprojekts: meta (Auftraggeber, datum = " +
      "Stichtag-Basis/Öffnungsdatum, Ausschreibungsgegenstand, Lose).",
    parameters: Type.Object({
      project: Type.String({ description: "Projekt-Name (OFS-Dir)" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "projekt_lesen", params });
      const p = safe(params.project);
      const data = p ? readJson(path.join(OFS_BASE, p, "projekt.json")) : { error: "ungültiger Projektname" };
      const out = (data as any).error ? data : ((data as any).meta ?? data);
      emit({ t: "tool_result", name: "projekt_lesen", ok: !(out as any).error });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  pi.registerTool({
    name: "audit_meta_lesen",
    label: "Audit-Meta lesen",
    description:
      "Liest den meta-Block aus audit.json eines Bieters: firma (persons, " +
      "legal_form), fn, vertretungsbefugnis — der BESTEHENDE Faktenstand " +
      "(Gap-Erkennung: fehlende fn/vertretungsbefugnis = Aufgabe).",
    parameters: Type.Object({
      project: Type.String(),
      bidder: Type.String({ description: "Bieter-Dir-Name unter B/" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "audit_meta_lesen", params });
      const p = safe(params.project);
      const b = safe(params.bidder);
      const file = p && b ? path.join(OFS_BASE, p, "B", b, "audit.json") : null;
      const data = file && existsSync(file) ? readJson(file) : { error: "audit.json nicht gefunden" };
      const meta = (data as any).meta;
      const out = (data as any).error ? data : (meta && Object.keys(meta).length ? meta : { hinweis: "audit.json ohne belegte meta-Felder" });
      emit({ t: "tool_result", name: "audit_meta_lesen", ok: !(out as any).error });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  pi.registerTool({
    name: "sidecar_lesen",
    label: "Sidecar lesen",
    description:
      "Liest die .meta.json eines Bieter-Dokuments (read-only) — z.B. den " +
      "Firmenbuchauszug als GEGENCHECK (dort steht die FN im Text-Feld). " +
      "datei = Dateiname OHNE .meta.json-Endung.",
    parameters: Type.Object({
      project: Type.String(),
      bidder: Type.String(),
      datei: Type.String({ description: "Dateiname ohne .meta.json (z.B. '2025-01-21 Firmenbuchauszug.pdf')" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "sidecar_lesen", params });
      const p = safe(params.project);
      const b = safe(params.bidder);
      const d = safe(params.datei);
      const file = p && b && d ? path.join(OFS_BASE, p, "B", b, `${d}.meta.json`) : null;
      const out =
        file && existsSync(file)
          ? readJson(file)
          : { error: `Sidecar nicht gefunden: ${d ?? "?"}.meta.json` };
      emit({ t: "tool_result", name: "sidecar_lesen", ok: !(out as any).error });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });
  };
}
