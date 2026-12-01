/** gliederung-cli — der GliederungFinder als Befehlszeile (für pi-Skills und bash-Agenten).
 *
 * Gleiche Engine wie die Werkzeuge (src/tools/gliederung.ts), aber zustandslos außen: der
 * Stand liegt in einer JSON-Datei (`--state`), das Dokument wird je Aufruf neu gelesen.
 * So kann jedes Modell, das nur `bash` hat, die Schleife fahren:
 *
 *   verzeichnis  --project P [--bidder B] --datei D --state S   Kandidaten; bei Verzeichnis gleich geplant
 *   planen       --state S --anzahl N [--titel "a|b|c"]         Soll-Gliederung festlegen
 *   lesen        --project P [--bidder B] --datei D [--zeile-von A --zeile-bis E] [--zeilennummern]
 *                                                                     Zeilenfenster (L<n> | Text)
 *   markieren    --state S --zeile N [--titel T] [--nummer X] [--typ ty]
 *   abschliessen --state S                                        Segmentbaum (der Bericht)
 *   text         --state S --nummer N [--zeilennummern] [--max-zeichen M]
 *
 * Jeder Befehl druckt EIN JSON-Objekt (stdout), Fehler stehen darin (`ok: false`), Exit 1.
 * OFS-Basis: X_PI_OFS_BASE > x-pi.config.json (wie die Werkzeuge).
 *
 * Run: npx tsx x-pi/src/gliederung-cli.ts <befehl> …
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

import { ladeKonfig } from "./konfig.js";
import { dokumentFenster, leseDokument, type LesenParams } from "./tools/dokument.js";
import {
  abschliessen,
  abschnittsText,
  kandidaten,
  markieren,
  neuerStand,
  planen,
  type GeplanteGliederung,
  type GliederungsStand,
  type Markierung,
} from "./tools/gliederung.js";

type Zustand = {
  project: string;
  bidder?: string;
  datei: string;
  geplant: GeplanteGliederung | null;
  markiert: Markierung[];
};

const USAGE = `gliederung-cli — Segmentbaum eines Dokuments (Engine: x-pi/src/tools/gliederung.ts)

  verzeichnis  --project P [--bidder B] --datei D --state S     Kandidaten; bei Verzeichnis gleich geplant
  planen       --state S --anzahl N [--titel "a|b|c"]          Soll-Gliederung festlegen
  lesen        --project P [--bidder B] --datei D [--zeile-von A --zeile-bis E] [--zeilennummern]
  markieren    --state S --zeile N [--titel T] [--nummer X] [--typ ty]
  abschliessen --state S                                       Segmentbaum (der Bericht)
  text         --state S --nummer N [--zeilennummern] [--max-zeichen M]

Jeder Befehl druckt EIN JSON-Objekt; ok:false + Exit 1 bei Fehlern.`;

/** argv → flags (`--key value`, `--flag`). Unbekannte Schlüssel sind ein Fehler. */
export function parseArgs(argv: string[], erlaubt: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) throw new Error(`unerwartetes Argument: ${token}`);
    const key = token.slice(2);
    if (!erlaubt.includes(key)) throw new Error(`unbekannte Option --${key}`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const braucht = (args: Record<string, string | true>, key: string): string => {
  const value = args[key];
  if (typeof value !== "string" || !value) throw new Error(`--${key} fehlt`);
  return value;
};
const optional = (args: Record<string, string | true>, key: string): string | undefined =>
  typeof args[key] === "string" ? (args[key] as string) : undefined;
const zahl = (value: string | undefined, key: string): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`--${key} muss eine ganze Zahl sein`);
  return n;
};

const zustandLaden = (datei: string): Zustand => {
  try {
    return JSON.parse(readFileSync(datei, "utf8")) as Zustand;
  } catch {
    throw new Error(`Zustand nicht lesbar: ${datei} (erst verzeichnis/planen aufrufen)`);
  }
};

const zustandSpeichern = (datei: string, stand: GliederungsStand, doc: { project: string; bidder?: string; datei: string }): void => {
  const zustand: Zustand = { ...doc, geplant: stand.geplant, markiert: stand.markiert };
  mkdirSync(dirname(datei), { recursive: true });
  writeFileSync(datei, JSON.stringify(zustand));
};

const standAusZustand = (ofsBase: string, zustand: Zustand): GliederungsStand =>
  Object.assign(neuerStand(leseDokument(ofsBase, { project: zustand.project, bidder: zustand.bidder, datei: zustand.datei })), {
    geplant: zustand.geplant,
    markiert: zustand.markiert,
  });

/** Ein Befehl; Ausgabe über `out` (stdout), Rückgabe = Exit-Code. */
export async function gliederungCli(argv: string[], out: (zeile: string) => void = (z) => console.log(z)): Promise<number> {
  const [befehl, ...rest] = argv;
  try {
    if (!befehl || befehl === "help" || befehl === "--help") {
      out(USAGE.trim());
      return befehl ? 0 : 2;
    }
    const cfg = ladeKonfig();
    const ofsBase = cfg.tools.kontext.ofsBase;
    const emit = (ergebnis: unknown): number => {
      out(JSON.stringify(ergebnis));
      return (ergebnis as { ok?: boolean }).ok === false ? 1 : 0;
    };
    switch (befehl) {
      case "verzeichnis": {
        const args = parseArgs(rest, ["project", "bidder", "datei", "state"]);
        const doc = { project: braucht(args, "project"), bidder: optional(args, "bidder"), datei: braucht(args, "datei") };
        const stand = neuerStand(leseDokument(ofsBase, doc));
        const listung = kandidaten(stand.lines);
        const geplant = listung.verzeichnis.length >= 3 || listung.verzeichnis_titel.length >= 3 ? planen(stand) : null;
        const state = braucht(args, "state");
        zustandSpeichern(state, stand, doc);
        return emit({
          ok: true,
          state,
          datei: stand.datei,
          parser: stand.parser,
          verzeichnis: stand.verzeichnis,
          zeilen_gesamt: stand.lines.length,
          frontmatter_zeilen: stand.frontmatter_zeilen,
          verzeichnis_eintraege: listung.verzeichnis,
          verzeichnis_titel: listung.verzeichnis_titel,
          ueberschriften: listung.ueberschriften.slice(0, 80),
          geplant,
          hinweis: geplant
            ? "Anzahl steht fest: markieren 1 … " + geplant.anzahl + (geplant.nummern ? " (nummer_im_dokument aus verzeichnis_eintraegen)" : " (titel aus verzeichnis_titel)")
            : "Hauptsegmente selbst bestimmen (lesen), dann planen --anzahl N --titel …",
        });
      }
      case "planen": {
        const args = parseArgs(rest, ["state", "anzahl", "titel"]);
        const state = braucht(args, "state");
        const zustand = zustandLaden(state);
        const stand = standAusZustand(ofsBase, zustand);
        const geplant = planen(stand, { anzahl: zahl(braucht(args, "anzahl"), "anzahl"), titel: optional(args, "titel")?.split("|") });
        zustandSpeichern(state, stand, zustand);
        return emit({ ok: true, geplant, hinweis: `markieren 1 … ${geplant.anzahl}` });
      }
      case "lesen": {
        const args = parseArgs(rest, ["project", "bidder", "datei", "zeile-von", "zeile-bis", "zeilennummern"]);
        const params: LesenParams = {
          project: braucht(args, "project"),
          bidder: optional(args, "bidder"),
          datei: braucht(args, "datei"),
          zeile_von: zahl(optional(args, "zeile-von"), "zeile-von"),
          zeile_bis: zahl(optional(args, "zeile-bis"), "zeile-bis"),
          mit_zeilennummern: args["zeilennummern"] === true || args["zeilennummern"] === undefined,
        };
        const fenster = dokumentFenster(leseDokument(ofsBase, params), params);
        return emit({ ok: true, ...fenster.details, kopf: fenster.kopf.trim(), text: fenster.text });
      }
      case "markieren": {
        const args = parseArgs(rest, ["state", "zeile", "titel", "nummer", "typ"]);
        const state = braucht(args, "state");
        const zustand = zustandLaden(state);
        const stand = standAusZustand(ofsBase, zustand);
        const ergebnis = markieren(stand, { zeile_start: zahl(braucht(args, "zeile"), "zeile"), titel: optional(args, "titel"), nummer_im_dokument: optional(args, "nummer"), typ: optional(args, "typ") });
        zustandSpeichern(state, stand, zustand);
        return emit(ergebnis);
      }
      case "abschliessen": {
        const args = parseArgs(rest, ["state"]);
        const state = braucht(args, "state");
        const stand = standAusZustand(ofsBase, zustandLaden(state));
        return emit(abschliessen(stand));
      }
      case "text": {
        const args = parseArgs(rest, ["state", "nummer", "zeilennummern", "max-zeichen"]);
        const state = braucht(args, "state");
        const stand = standAusZustand(ofsBase, zustandLaden(state));
        const nummer = braucht(args, "nummer");
        const text = abschnittsText(stand, nummer, args["zeilennummern"] === true);
        if (text === null) return emit({ ok: false, fehler: `Segment ${nummer} nicht markiert (bisher: ${stand.markiert.map((m) => m.nummer).join(", ") || "keine"})` });
        const deckel = zahl(optional(args, "max-zeichen"), "max-zeichen") ?? 40_000;
        const index = stand.markiert.findIndex((m) => m.nummer === nummer || m.nummer_im_dokument === nummer);
        const m = stand.markiert[index]!;
        return emit({ ok: true, nummer: m.nummer, titel: m.titel, zeile_start: m.zeile_start, zeile_end: stand.markiert[index + 1] ? stand.markiert[index + 1]!.zeile_start - 1 : stand.lines.length, zeichen: text.length, gekuerzt: text.length > deckel, text: text.slice(0, deckel) });
      }
      default:
        throw new Error(`unbekannter Befehl: ${befehl}\n${USAGE}`);
    }
  } catch (error) {
    out(JSON.stringify({ ok: false, fehler: error instanceof Error ? error.message : String(error) }));
    return 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  gliederungCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(String(error));
      process.exitCode = 1;
    },
  );
}
