/** Mission-Registry — datengetrieben (Blaupause §2): eine Mission ist ein
 * Paar `<name>.config.json` + `<name>.prompt.md` im Missionen-Dir. Neue
 * Mission = neue Dateien, KEINE Harness-Änderung. Der Job wählt per `fakt`. */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

export interface Mission {
  fakt: string;
  name: string;
  systemPrompt: string;
  userPrompt(params: MissionJob): string;
  /** `schema` (JSON-Schema): Das Modell gibt den Bericht über `bericht_abgeben` ab; ohne Schema tippt es ihn. */
  bericht: { required: string[]; fnNullable: boolean; schema?: Record<string, unknown> };
  schreiben: { fakt: string; enabled: boolean };
  /** Kern-Werkzeugfamilien der Mission (status, kontext, gliederung, schreiben); null = alle. */
  werkzeuge: string[] | null;
  /** Toolpacks der Mission (z. B. firmenbuch); null = die der Konfig, [] = keine. */
  toolpacks: string[] | null;
}

export interface MissionJob {
  project: string;
  /** Bieter-Dir unter B/ — entfällt bei Missionen aufs A-Verzeichnis (Ausschreibung, z.B. aab_sektionen). */
  bidder?: string;
  fn?: string;
  stichtag?: string;
  dokument?: string;
  /** Freitext-Frage einer laufenden Prüfung (Mission firmen_auskunft). */
  frage?: string;
  fakt: string;
  /** Modell-Override für diesen Lauf (`provider@model`) — für A/B-Vergleiche; Default: Konfig. */
  model?: string;
}

export function isMissionJob(x: unknown): x is MissionJob {
  if (typeof x !== "object" || x === null) return false;
  const j = x as Record<string, unknown>;
  return (
    typeof j.project === "string" &&
    (j.bidder === undefined || typeof j.bidder === "string") &&
    typeof j.fakt === "string" &&
    (j.model === undefined || typeof j.model === "string")
  );
}

/** Platzhalter füllen; unbekannte Platzhalter (die *_hinweis-Texte) bleiben stehen für ihren eigenen Schritt. */
function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, k: string) => vars[k] ?? match);
}

export function ladeMissionen(dir: string): Map<string, Mission> {
  const abs = path.resolve(process.cwd(), dir);
  const out = new Map<string, Mission>();
  if (!existsSync(abs)) return out;
  for (const f of readdirSync(abs).sort()) {
    if (!f.endsWith(".config.json")) continue;
    const base = f.slice(0, -".config.json".length);
    let cfg: Record<string, unknown>;
    try {
      cfg = JSON.parse(readFileSync(path.join(abs, f), "utf8"));
    } catch {
      continue; // kaputte Config überspringen laut (Registry wirft beim Zugriff)
    }
    const fakt = String(cfg.fakt ?? "");
    const promptFile = String(cfg.promptFile ?? `${base}.prompt.md`);
    const promptPath = path.join(abs, promptFile);
    if (!fakt || !existsSync(promptPath)) continue;
    const systemPrompt = readFileSync(promptPath, "utf8");
    const cfgAny = cfg as any;
    out.set(fakt, {
      fakt,
      name: String(cfg.name ?? fakt),
      systemPrompt,
      userPrompt: (p) => {
        // Grund-Variablen (füllen den Text) und Hinweis-Texte (ersetzen ihren Platzhalter
        // NUR wenn der Job den Wert trägt) — frühere Versionen füllten `{fn_hinweis}` schon
        // beim fill() mit der „mit fn“-Variante, auch wenn fn fehlte.
        const vars: Record<string, string> = {
          project: p.project,
          bidder: p.bidder ?? "",
          fn: p.fn ?? "",
          stichtag: p.stichtag ?? "",
          dokument: p.dokument ?? "",
          frage: p.frage ?? "",
        };
        const hinweis = (mit: string, fehlend: string, da: boolean): string =>
          da ? fill(mit, vars) : fehlend;
        return fill(String(cfgAny.userPrompt ?? "Job {fakt} für {bidder} in {project}. Beginne jetzt."), vars)
          .replace("{fn_hinweis}", hinweis(String(cfgAny.fnHinweis ?? ""), String(cfgAny.fnHinweisFehlend ?? ""), Boolean(p.fn)))
          .replace("{stichtag_hinweis}", hinweis(String(cfgAny.stichtagHinweis ?? ""), String(cfgAny.stichtagHinweisFehlend ?? ""), Boolean(p.stichtag)))
          .replace("{bidder_hinweis}", hinweis(String(cfgAny.bidderHinweis ?? ""), String(cfgAny.bidderHinweisFehlend ?? ""), Boolean(p.bidder)))
          .replace("{dokument_hinweis}", p.dokument ? `Dokument: ${p.dokument}.` : "Dokument: FEHLT — Job abbrechen (Mission braucht dokument).");
      },
      bericht: {
        required: cfgAny.bericht?.schema?.required ?? cfgAny.bericht?.required ?? [],
        schema: cfgAny.bericht?.schema,
        fnNullable: cfgAny.bericht?.fnNullable !== false,
      },
      schreiben: {
        fakt: String(cfgAny.schreiben?.fakt ?? fakt),
        enabled: cfgAny.schreiben?.enabled !== false,
      },
      werkzeuge: Array.isArray(cfgAny.werkzeuge) ? cfgAny.werkzeuge.map(String) : null,
      toolpacks: Array.isArray(cfgAny.toolpacks) ? cfgAny.toolpacks.map(String) : null,
    });
  }
  return out;
}
