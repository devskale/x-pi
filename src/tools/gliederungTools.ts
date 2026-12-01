/** Werkzeuge des GliederungFinders (Kern-Tools, domain-frei): Segmentbaum eines Dokuments
 *  in drei Schritten — Kandidaten/Planen, Markieren (mit sofortiger Prüfung), Abschließen
 *  (Segmente Start/Ende + Baum) — plus Segment-Text für den nächsten Schritt.
 *  Die Logik ist rein (src/tools/gliederung.ts); hier nur I/O (Dokument lesen), Stand je
 *  Dokument und Protokoll. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

import { emit } from "../protokoll.js";
import type { FbPiKonfig } from "../konfig.js";
import { leseDokument } from "./dokument.js";
import {
  abschliessen,
  abschnittsText,
  kandidaten,
  markieren,
  neuerStand,
  planen,
  type GliederungsStand,
} from "./gliederung.js";

const MAX_SEGMENT_ZEICHEN = 40_000;

const dokumentParams = {
  project: Type.String(),
  bidder: Type.Optional(Type.String({ description: "Bieter-Dir unter B/; weglassen für A-Verzeichnis" })),
  datei: Type.String({ description: "Dateiname inkl. Endung (PDF: bester .md-Zwilling in md/; oder .md)" }),
};

export function gliederungTools(cfg: FbPiKonfig): (pi: ExtensionAPI) => void {
  const OFS_BASE = cfg.tools.kontext.ofsBase;
  const staende = new Map<string, GliederungsStand>();

  const standFür = (params: { project: string; bidder?: string; datei: string }): GliederungsStand => {
    const key = `${params.project}|${params.bidder ?? "A"}|${params.datei}`;
    let stand = staende.get(key);
    if (!stand) {
      const doc = leseDokument(OFS_BASE, params);
      stand = neuerStand(doc);
      staende.set(key, stand);
    }
    return stand;
  };

  /** Fehler als Tool-Ergebnis statt Abwurf — der Agent sieht die Meldung und korrigiert. */
  const sicher = async <T>(name: string, params: unknown, fn: () => T): Promise<{ content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> }> => {
    emit({ t: "tool_call", name, params });
    try {
      const out = fn();
      emit({ t: "tool_result", name, ok: true });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    } catch (error) {
      const meldung = error instanceof Error ? error.message : String(error);
      emit({ t: "tool_result", name, ok: false, fehler: meldung.slice(0, 300) });
      return { content: [{ type: "text", text: JSON.stringify({ ok: false, fehler: meldung }) }], details: {} };
    }
  };

  const alsText = (ergebnis: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(ergebnis) }],
    details: {} as Record<string, unknown>,
  });

  return (pi: ExtensionAPI): void => {
    pi.registerTool({
      name: "dok_verzeichnis",
      label: "Dokument-Gliederungskandidaten",
      description:
        "Schritt 1 des GliederungFinders: lädt das Dokument (Zeilenbasis ohne Frontmatter) und liefert " +
        "die Kandidaten für die Hauptsegmente — nummerierte Verzeichniseinträge (Punktführer) und/oder " +
        "Markdown-Überschriften mit Zeile und Ebene — dazu zeilen_gesamt. Liegt ein nummeriertes " +
        "Verzeichnis vor (≥ 3 Einträge), steht die Anzahl schon fest (geplant). Sonst: Anzahl und Titel " +
        "selbst bestimmen und mit dok_gliederung_planen festlegen.",
      parameters: Type.Object({ ...dokumentParams }),
      execute: async (_id, params) =>
        sicher("dok_verzeichnis", params, () => {
          const stand = standFür(params);
          const listung = kandidaten(stand.lines);
          const geplant = listung.verzeichnis.length >= 3 || listung.verzeichnis_titel.length >= 3 ? planen(stand) : null;
          return {
            ok: true,
            datei: stand.datei,
            parser: stand.parser,
            verzeichnis: stand.verzeichnis,
            zeilen_gesamt: stand.lines.length,
            frontmatter_zeilen: stand.frontmatter_zeilen,
            verzeichnis_eintraege: listung.verzeichnis,
            verzeichnis_titel: listung.verzeichnis_titel,
            ueberschriften: listung.ueberschriften.slice(0, 60),
            geplant,
            hinweis: geplant
              ? geplant.nummern
                ? "Anzahl steht fest (nummeriertes Verzeichnis): jetzt Segment für Segment mit dok_segment_markieren markieren (1 … " + geplant.anzahl + "), titel/nummer_im_dokument aus verzeichnis_eintraege."
                : "Anzahl steht fest (Verzeichnis ohne Nummern): jetzt Segment für Segment mit dok_segment_markieren markieren (1 … " + geplant.anzahl + "), titel aus verzeichnis_titel — die Zeile muss den Titel tragen."
              : "Kein Verzeichnis — Hauptsegmente aus den Überschriften/dem Text bestimmen, dann dok_gliederung_planen(anzahl, titel).",
          };
        }),
    });

    pi.registerTool({
      name: "dok_gliederung_planen",
      label: "Gliederung festlegen (Anzahl + Titel)",
      description:
        "Legt die Soll-Gliederung fest, wenn das Dokument kein nummeriertes Verzeichnis trägt: " +
        "anzahl der Hauptsegmente und ihre Titel (in Dokumentreihenfolge). Danach markieren.",
      parameters: Type.Object({
        ...dokumentParams,
        anzahl: Type.Number({ description: "Zahl der Hauptsegmente" }),
        titel: Type.Optional(Type.Array(Type.String(), { description: "Titel je Segment in Dokumentreihenfolge" })),
      }),
      execute: async (_id, params) =>
        sicher("dok_gliederung_planen", params, () => {
          const stand = standFür(params);
          const geplant = planen(stand, { anzahl: params.anzahl, titel: params.titel });
          return { ok: true, geplant, hinweis: `Jetzt Segment 1 … ${geplant.anzahl} mit dok_segment_markieren markieren.` };
        }),
    });

    pi.registerTool({
      name: "dok_segment_markieren",
      label: "Segment-Anfang markieren (geprüft)",
      description:
        "Schritt 2, je Hauptsegment EIN Aufruf in Dokumentreihenfolge: zeile_start = Zeilennummer " +
        "(L<n> aus dok_lesen), titel = Titel, so wie er in der Zeile steht (oder im Verzeichnis), " +
        "nummer_im_dokument nur wenn das Dokument nummeriert („5“, „5.3“). Sofortige Prüfung: " +
        "Reihenfolge, Zeile existiert, Zeile ist der Segmentanfang (Nummer oder Titel — Toleranz " +
        "2 Zeilen für Marker/Leerzeilen). Bei ok:false steht die Meldung und Kandidaten darin — " +
        "damit korrigieren und erneut aufrufen.",
      parameters: Type.Object({
        ...dokumentParams,
        zeile_start: Type.Number({ description: "Zeilennummer des Segmentanfangs (1-basiert, Basis ohne Frontmatter)" }),
        titel: Type.Optional(Type.String({ description: "Titel des Segments, wie in der Zeile bzw. im Verzeichnis" })),
        nummer_im_dokument: Type.Optional(Type.String({ description: "Nummer im Dokument („5“, „5.3“) — nur bei nummerierter Gliederung" })),
        typ: Type.Optional(Type.String({ description: "Kurze Typ-Kennung (frei, z. B. eignung, formal, urkunde, neutral)" })),
      }),
      execute: async (_id, params) => {
        emit({ t: "tool_call", name: "dok_segment_markieren", params: { zeile_start: params.zeile_start, titel: params.titel, nummer_im_dokument: params.nummer_im_dokument } });
        const ergebnis = markieren(standFür(params), params);
        emit({ t: "tool_result", name: "dok_segment_markieren", ok: ergebnis.ok, ...(ergebnis.ok ? { bisher: ergebnis.bisher } : { fehler: ergebnis.fehler }) });
        return alsText(ergebnis);
      },
    });

    pi.registerTool({
      name: "dok_gliederung_abschliessen",
      label: "Gliederung abschließen (Segmente + Baum)",
      description:
        "Schritt 3, wenn alle Hauptsegmente markiert sind: löst die Segmente heraus " +
        "(zeile_start/zeile_end/zeichen je Segment, Untergliederung als Baum `kinder`) und liefert " +
        "den Bericht. Deine LETZTE Nachricht ist GENAU dieser JSON — nichts davor/danach.",
      parameters: Type.Object({ ...dokumentParams }),
      execute: async (_id, params) =>
        sicher("dok_gliederung_abschliessen", params, () => {
          const bericht = abschliessen(standFür(params));
          // Der Bericht ist das Ergebnis der ENGINE, nicht das, was das Modell am Ende
          // abtippt: run.ts liest ihn hier (Maschinen-Bericht schlägt den Modelltext).
          (globalThis as Record<string, unknown>).__xpi_maschinen_ergebnis = bericht;
          return bericht;
        }),
    });

    pi.registerTool({
      name: "dok_segment_text",
      label: "Segment-Text (Start–Ende)",
      description:
        "Text EINES markierten Segments (Start–Ende aus der Gliederung), optional mit Zeilennummern; " +
        "der Input für den nächsten Schritt (z. B. Kriterien-Extraktion je Segment).",
      parameters: Type.Object({
        ...dokumentParams,
        nummer: Type.String({ description: "laufende Nummer des Segments (1…) oder seine Nummer im Dokument" }),
        mit_zeilennummern: Type.Optional(Type.Boolean()),
        max_zeichen: Type.Optional(Type.Number({ description: "Deckel (Default 40000); Rest über dok_lesen zeile_von/zeile_bis" })),
      }),
      execute: async (_id, params) =>
        sicher("dok_segment_text", params, () => {
          const stand = standFür(params);
          const text = abschnittsText(stand, params.nummer, params.mit_zeilennummern ?? false);
          if (text === null) return { ok: false, fehler: `Segment ${params.nummer} nicht markiert (bisher: ${stand.markiert.map((m) => m.nummer).join(", ") || "keine"})` };
          const deckel = params.max_zeichen ?? MAX_SEGMENT_ZEICHEN;
          const index = stand.markiert.findIndex((m) => m.nummer === params.nummer || m.nummer_im_dokument === params.nummer);
          const m = stand.markiert[index]!;
          const zeileEnde = stand.markiert[index + 1] ? stand.markiert[index + 1]!.zeile_start - 1 : stand.lines.length;
          return {
            ok: true,
            nummer: m.nummer,
            titel: m.titel,
            zeile_start: m.zeile_start,
            zeile_end: zeileEnde,
            zeichen: text.length,
            gekuerzt: text.length > deckel,
            text: text.slice(0, deckel),
          };
        }),
    });
  };
}
