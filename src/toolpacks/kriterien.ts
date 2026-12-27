/** Toolpack kriterien — Kriterienliste einer Ausschreibung aufbauen (Mission kriterien_liste). Die Logik steht in
 * src/tools/kriterienliste.ts; hier nur Dokument lesen, Werkzeuge anbieten, Protokoll. Schreibt nichts: Die Liste
 * geht als Bericht an den Aufrufer (strukt2meta), der Felder nachschärft, gegenprüft und speichert. */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { emit } from "../protokoll.js";
import type { FbPiKonfig } from "../konfig.js";
import { leseDokument } from "../tools/dokument.js";
import { aendern, ergebnis, lies, neuerStand, offeneZeilen, register, zeigeZeilen, type Aenderung, type Stand } from "../tools/kriterienliste.js";

const zeilen = Type.String({ description: 'Zeilen des Dokuments, die diese Regelung tragen, z. B. "120-126, 131"' });
const frei = Type.Object({}, { additionalProperties: true });
const felder = {
  anforderungstyp: Type.Optional(Type.String({ description: "Pflichtdokument | Bedarfsfall | Optional" })),
  bedingung: Type.Optional(Type.String()),
  pruefebene: Type.Optional(Type.String({ description: "bieter | verfahren | feststellung, laut Regeln" })),
  fristen: Type.Optional(Type.Array(frei)),
  formulare: Type.Optional(Type.Array(frei)),
  gewichtung_punkte: Type.Optional(Type.Number()),
  geltung_lose: Type.Optional(Type.Array(Type.String())),
  quelle: Type.Optional(Type.String({ description: "alle Fundstellen mit Nummer, z. B. Punkt 5.3.(3), 6.10.(2)" })),
};

export function kriterienToolpack(cfg: FbPiKonfig): ((pi: ExtensionAPI) => void)[] {
  let stand: Stand | null = null;
  let durchgesehen = false;
  const datei = cfg.tools.kriterien.standDatei;
  /** Stand je Schritt in eine Datei: Das Protokoll kappt lange Zeilen, und ein abgebrochener Lauf setzt hier fort. */
  const sichere = (fertig?: ReturnType<typeof ergebnis>) => {
    if (datei) writeFileSync(datei, JSON.stringify({ stand, ...(fertig ? { ergebnis: fertig } : {}) }, null, 1));
  };
  const beginne = (text: string): Stand => {
    const neu = neuerStand(text, cfg.tools.kriterien.abschnittZeichen);
    if (!datei || !existsSync(datei)) return neu;
    const alt = JSON.parse(readFileSync(datei, "utf8")).stand as Stand;
    const gleich = JSON.stringify([alt.zeilen, alt.abschnitte]) === JSON.stringify([neu.zeilen, neu.abschnitte]);
    return gleich ? alt : neu;
  };

  const werkzeug = (name: string, fn: (p: any) => string) => async (_id: string, params: unknown) => {
    let text: string;
    try {
      text = fn(params);
      emit({ t: "tool_result", name, ok: true, kriterien: stand?.kriterien.length ?? 0 });
    } catch (err) {
      const fehler = err instanceof Error ? err.message : String(err);
      emit({ t: "tool_result", name, ok: false, fehler: fehler.slice(0, 300) });
      text = `FEHLER: ${fehler}`;
    }
    return { content: [{ type: "text" as const, text }], details: {} };
  };
  const da = (): Stand => {
    if (!stand) throw new Error("erst ausschreibung_lesen mit abschnitt 1");
    return stand;
  };

  return [
    (pi) => {
      pi.registerTool({
        name: "ausschreibung_lesen",
        label: "Abschnitt lesen",
        description:
          "Gibt den genannten Abschnitt der Ausschreibung mit Zeilennummern, dazu die schon angelegten Kriterien. Der Reihe nach: " +
          "Der nächste Abschnitt kommt erst, wenn im laufenden jede Zeile zugeordnet oder weggelassen ist.",
        parameters: Type.Object({
          project: Type.String(),
          datei: Type.String(),
          abschnitt: Type.Number({ description: "1, 2, 3 …" }),
        }),
        execute: werkzeug("ausschreibung_lesen", (p) => {
          stand ??= beginne(leseDokument(cfg.tools.kontext.ofsBase, { project: p.project, datei: p.datei }).text);
          const a = lies(stand, p.abschnitt);
          return `Abschnitt ${a.abschnitt} von ${a.von}\n\n${a.text}\n\nBisher angelegt: ${register(stand).join("; ") || "nichts"}` + (stand.offen >= p.abschnitt ? `\n\nSchon bearbeitet bis Abschnitt ${stand.offen + 1}, mach dort weiter.\n${stand.kriterien.map((k) => `${k.id} ${k.name}: ${k.anforderung}`).join("\n")}` : "");
        }),
      });
      pi.registerTool({
        name: "kriterien_aendern",
        label: "Kriterien anlegen, erweitern, zusammenlegen",
        description:
          "Ordnet die Regelungen des laufenden Abschnitts zu, alles in einem Aufruf: neu (eigenes Kriterium, die ID vergibt das " +
          "Werkzeug), erweitern (bestehendes Kriterium ergänzen oder berichtigen; anforderung ist der ganze neue Text), " +
          "zusammenlegen (id geht in einem anderen auf), weggelassen (Zeilen, die das Angebot nicht betreffen, mit Grund). " +
          "Dieselbe Zeile darf bei mehreren Kriterien stehen. Antwortet mit den Zeilen, die noch offen sind. Bei FEHLER gilt keine der Änderungen.",
        parameters: Type.Object({
          neu: Type.Optional(Type.Array(Type.Object({
            name: Type.String(),
            typ: Type.String({ description: "Formal | Eignung | Zuschlag" }),
            kategorie: Type.String({ description: "Kürzel, z. B. BERUFL" }),
            anforderung: Type.String({ description: "vollständiger Arbeitsauftrag für die Prüfung" }),
            dokumente: Type.Array(Type.String()),
            zeilen,
            ...felder,
          }))),
          erweitern: Type.Optional(Type.Array(Type.Object({
            id: Type.String(),
            zeilen,
            anforderung: Type.Optional(Type.String({ description: "der ganze neue Text, Bisheriges eingeschlossen" })),
            name: Type.Optional(Type.String()),
            dokumente: Type.Optional(Type.Array(Type.String({ description: "vollständige neue Liste" }))),
            ...felder,
          }))),
          zusammenlegen: Type.Optional(Type.Array(Type.Object({ id: Type.String(), in: Type.String() }))),
          weggelassen: Type.Optional(Type.Array(Type.Object({ zeilen, grund: Type.String() }))),
        }),
        execute: werkzeug("kriterien_aendern", (p: Aenderung) => {
          const s = da();
          const { angelegt, offen } = aendern(s, p);
          durchgesehen = false;
          sichere();
          const naechster = s.offen + 2 <= s.abschnitte.length ? `Weiter mit ausschreibung_lesen, abschnitt ${s.offen + 2}.` : "Das war der letzte Abschnitt. Weiter mit kriterien_abschliessen.";
          return `Angelegt: ${angelegt.join("; ") || "nichts"}.\n` + (offen.length ? `Noch offen, zuordnen oder weglassen:\n${zeigeZeilen(s, offen)}` : `Abschnitt fertig. ${naechster}`);
        }),
      });
      pi.registerTool({
        name: "kriterien_abschliessen",
        label: "Liste durchsehen und abschließen",
        description:
          "Nach dem letzten Abschnitt. Der erste Aufruf zeigt die ganze Liste und alles Weggelassene zur Durchsicht; danach mit " +
          "kriterien_aendern berichtigen, was nicht stimmt. Der Aufruf mit durchgesehen=true schließt ab.",
        parameters: Type.Object({ durchgesehen: Type.Boolean() }),
        execute: werkzeug("kriterien_abschliessen", (p) => {
          const s = da();
          const e = ergebnis(s);
          if (!durchgesehen || !p.durchgesehen) {
            durchgesehen = true;
            return (
              `KRITERIEN\n${e.kriterien.map((k) => `${k.id} ${k.name} (${k.quelle ?? "ohne quelle"}): ${k.anforderung}`).join("\n")}\n\n` +
              `WEGGELASSEN\n${e.weggelassen.map((w) => `L${w.zeilen.map((b) => `${b.von}-${b.bis}`).join(", ")} ${w.grund}: ${w.text.slice(0, 400)}`).join("\n")}\n\n` +
              "Prüfe: Fragen zwei Kriterien dasselbe? Ändert eine Regelung mehrere Kriterien, steht aber nur bei einem? Betrifft etwas Weggelassenes doch das Angebot? " +
              "Berichtige mit kriterien_aendern, dann kriterien_abschliessen mit durchgesehen=true."
            );
          }
          sichere(e);
          (globalThis as Record<string, unknown>).__xpi_maschinen_ergebnis = e;
          return "Abgeschlossen. Antworte nur noch mit: fertig";
        }),
      });
    },
  ];
}
