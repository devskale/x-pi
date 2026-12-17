/** Toolpack firmenbuch — fb-pi-Missionen (gf_stand): firmenindex-Zugang +
 * deterministische FN-Auflösung. Ein Toolpack ist eine Datei mit einer
 * Factory `firmenbuchToolpack(cfg) → Tool-Factories[]`; aktiviert via
 * x-pi.config.json → toolpacks: ["firmenbuch"] (keine Hardcodings). */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { emit } from "../protokoll.js";

/** FUND 2 (x-pi-zuverlaessigkeit): garantiert tool_result für JEDEX Tool —
 * auch bei Exception. Ohne dies war ein transienter Tool-Fehler unsichtbar
 * (Agent narruerte „Tool fehlt", kein tool_result-Event, keine Diagnose). */
export type ToolTextResult = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> };

export async function safeExecute(
  name: string,
  fn: (...args: any[]) => Promise<ToolTextResult>,
  ...args: any[]
): Promise<ToolTextResult> {
  try {
    return await fn(...args);
  } catch (err) {
    emit({ t: "tool_result", name, ok: false, error: String(err).slice(0, 200) });
    return {
      content: [{ type: "text", text: `FEHLER in ${name}: ${String(err).slice(0, 250)}` }],
      details: {},
    };
  }
}
import type { FbPiKonfig } from "../konfig.js";

/** Konto-Token (Phase 3): env → credgoo → anonym. Anonym bleiben Details
 * teilweise 403 (suche/firma) — vertretung ist frei. */
function resolveFiToken(tokenEnv: string, tokenCommand: string[]): string | null {
  const fromEnv = process.env[tokenEnv]?.trim();
  if (fromEnv) return fromEnv;
  const r = spawnSync(tokenCommand[0] ?? "credgoo", tokenCommand.slice(1) ?? [], {
    encoding: "utf8", timeout: 10_000,
  });
  const out = (r.stdout ?? "").trim();
  return r.status === 0 && out && !out.startsWith("Service not found") ? out : null;
}

async function callFi(
  apiUrl: string,
  path: string,
  params: Record<string, string> = {},
  token: string | null = null,
  throttle?: () => void,
): Promise<unknown> {
  const url = new URL(apiUrl);
  url.searchParams.set("e", path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  throttle?.(); // Drossel-Respekt: ≥crawlDelayMs zwischen Calls eines Laufs
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  });
  const body = await res.text();
  try {
    return JSON.parse(body);
  } catch {
    return { error: "non_json", status: res.status, body: body.slice(0, 200) };
  }
}

/** API-Lesen statt API-Wissen (Issue fb-agent-firmenindex-api-churn):
 * Der Response-Vertrag lebt am Service — seit firmenindex 06c8394b
 * maschinenlesbar unter `?e=index › bereiche[].vertraege[endpoint].schema`
 * (pydantic-generiert, EINE Quelle für Index UND openapi). Hier: einmal pro
 * Prozess lesen, kompakte Kurzfassung (_vertrag) an jedes Tool-Ergebnis
 * hängen — der Agent liest den Vertrag zur Laufzeit aus dem Ergebnis statt
 * aus einer gealterten Prompt-Kopie. Fail-open: Index unerreichbar →
 * api_version:null, _vertrag:null — die Tools laufen weiter. */
let vertragsCache: {
  api_version: string | null;
  version: string | null;
  vertrag: (endpoint: string) => Record<string, unknown> | null;
} | null = null;

export async function ladeVertraege(
  apiUrl: string,
  token: string | null,
): Promise<NonNullable<typeof vertragsCache>> {
  if (vertragsCache) return vertragsCache;
  try {
    const idx = (await callFi(apiUrl, "index", {}, token)) as Record<string, any>;
    const vertraege: Record<string, any> = {};
    for (const b of idx?.bereiche ?? []) Object.assign(vertraege, b?.vertraege ?? {});
    vertragsCache = {
      api_version: idx?.agent_api_version ?? null,
      version: idx?.version ?? null,
      vertrag: (endpoint: string) => {
        const s = vertraege[endpoint]?.schema;
        if (!s) return null;
        return {
          endpoint,
          quelle: "api?e=index › vertraege",
          required: s.required ?? [],
          felder: Object.keys(s.properties ?? {}),
          semantik: String(s.description ?? "").slice(0, 600),
        };
      },
    };
  } catch {
    vertragsCache = { api_version: null, version: null, vertrag: () => null };
  }
  return vertragsCache;
}

/** Drift-Canary (Issue #3): Kern-Endpunkte müssen einen vertraege-Vertrag im
 * Index tragen + agent_api_version lesbar — Schema-Abweichung früh melden
 * statt aus kaputten Produktions-Missionen zu erfahren. */
export async function firmenindexVertragsCanary(cfg: FbPiKonfig): Promise<{
  ok: boolean;
  fehlt: string[];
  api_version: string | null;
  version: string | null;
}> {
  const api = cfg.tools.firmenindex.apiUrl;
  const token = resolveFiToken(cfg.tools.firmenindex.tokenEnv, cfg.tools.firmenindex.tokenCommand);
  const v = await ladeVertraege(api, token);
  const braucht = ["gisa/{fn}", "firmen/{fn}/vertretung", "insolvenz/{fn}"];
  const fehlt = braucht.filter((e) => !v.vertrag(e));
  return { ok: fehlt.length === 0 && v.api_version !== null, fehlt, api_version: v.api_version, version: v.version };
}

export function firmenindexTools(cfg: FbPiKonfig): (pi: ExtensionAPI) => void {
  const API = cfg.tools.firmenindex.apiUrl;
  const TOKEN = resolveFiToken(cfg.tools.firmenindex.tokenEnv, cfg.tools.firmenindex.tokenCommand);
  const delayMs = cfg.tools.firmenindex.crawlDelayMs ?? 5000;
  let lastCall = 0;
  const throttle = (): void => {
    const wait = delayMs - (Date.now() - lastCall);
    if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    lastCall = Date.now();
  };
  return (pi: ExtensionAPI): void => {
  pi.registerTool({
    name: "firmenindex_vertretung",
    label: "Firmenindex Vertretung",
    description:
      "Vertretungsbefugte Personen einer Firma laut Firmenindex zum Stichtag. " +
      "fn = Firmenbuchnummer (z.B. '195777h'). stichtag = 'YYYY-MM-DD' (Pflicht; " +
      "i.d.R. das Projektdatum/Öffnungsdatum). Felder des Ergebnisses laut " +
      "_vertrag im Ergebnis (aus api?e=index › vertraege['firmen/{fn}/vertretung']).",
    parameters: Type.Object({
      fn: Type.String({ description: "Firmenbuchnummer, z.B. 195777h" }),
      stichtag: Type.String({ description: "Stichtag YYYY-MM-DD" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "firmenindex_vertretung", params });
      let out: unknown;
      try {
        const raw = await callFi(API, `firmen/${params.fn}/vertretung`, { stichtag: params.stichtag }, TOKEN, throttle);
        const v = await ladeVertraege(API, TOKEN);
        out = { ...(raw as object), api_version: v.api_version, _vertrag: v.vertrag("firmen/{fn}/vertretung") };
        emit({ t: "tool_result", name: "firmenindex_vertretung", ok: !((out as any)?.error) });
      } catch (err) {
        out = { error: String(err).slice(0, 200) };
        emit({ t: "tool_result", name: "firmenindex_vertretung", ok: false });
      }
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  pi.registerTool({
    name: "firmenindex_suche",
    label: "Firmenindex-Suche",
    description:
      "Firmensuche nach Name → FN (FREI: Endpunkt 'search', Param 'query'). " +
      "Auch mit Feldern für Anschrift und Branche, allein oder neben dem Namen: " +
      "'strasse:renngasse plz:1010', 'ort:wien', '#steuerberater'. " +
      "Liefert results[{fn, name, legal_form, status, seat, former_names, …}] — " +
      "former_names löst Umbenennungen auf (wichtig bei Namens-Diskrepanzen). " +
      "Bei 'verfügbar: false' NICHT raten: FN über fn_ermitteln.",
    parameters: Type.Object({
      query: Type.String({ description: "Firmenname (oder Teil)" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "firmenindex_suche", params });
      let out: unknown;
      try {
        const raw = (await callFi(API, "search", { query: params.query }, TOKEN, throttle)) as Record<string, unknown>;
        if (raw?.error === "Forbidden") {
          out = { verfügbar: false, grund: "suche Token-gegate­d (Konto: Phase 3) — FN aus Kontext ermitteln" };
        } else {
          out = raw;
        }
      } catch (err) {
        out = { verfügbar: false, grund: String(err).slice(0, 150) };
      }
      emit({ t: "tool_result", name: "firmenindex_suche", ok: true });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  // gisa_abrufen (27.10., Mission gisaStand): GISA-Gewerbeberechtigungen mit
  // dreiwertigem count-Vertrag (firmenindex d59bea4). FI_AGENT_TOKEN nötig —
  // ohne Token LAUTER Fehler (nie still ohne Register-Daten antworten).
  pi.registerTool({
    name: "insolvenz_abrufen",
    label: "Insolvenzverfahren (Firmenindex)",
    description:
      "Insolvenz-Sicht einer FN laut Firmenindex (Gegenwarts-Check): liefert " +
      "{fn, proceedings[]}. Leeres proceedings = kein Verfahren verzeichnet " +
      "(beruhigende Bestätigung, heute gültig); nicht-leer = jedes Element " +
      "1:1 übernehmen (Art/Datum wie geliefert), Red-Flag gegenüber Bieter-" +
      "Dokumenten mit älterem Ausstellungsdatum. Nicht werten, nur liefern.",
    parameters: Type.Object({
      fn: Type.String({ description: "Firmenbuchnummer, z.B. 127011g" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "insolvenz_abrufen", params });
      let out: unknown;
      try {
        const rawIns = await callFi(API, `insolvenz/${params.fn}`, {}, TOKEN, throttle);
        const vIns = await ladeVertraege(API, TOKEN);
        out = { ...(rawIns as object), api_version: vIns.api_version, _vertrag: vIns.vertrag("insolvenz/{fn}") };
        emit({
          t: "tool_result",
          name: "insolvenz_abrufen",
          ok: Array.isArray((out as any)?.proceedings),
          verfahren: Array.isArray((out as any)?.proceedings) ? (out as any).proceedings.length : undefined,
        });
      } catch (err) {
        out = { error: String(err).slice(0, 200) };
        emit({ t: "tool_result", name: "insolvenz_abrufen", ok: false });
      }
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });

  pi.registerTool({
    name: "gisa_abrufen",
    label: "GISA-Gewerbeberechtigungen (Register)",
    description:
      "GISA-Registerabgleich: Gewerbeberechtigungen einer FN. Antwort-Vertrag " +
      "(dreiwertiger count u.a.) steht AUTHORITATIV im _vertrag-Feld des " +
      "Ergebnisses (aus api?e=index › vertraege['gisa/{fn}']) — Folge ihm. " +
      "RUHEND 1:1 übernehmen, nichts werten.",
    parameters: Type.Object({
      fn: Type.String({ description: "Firmenbuchnummer, z.B. 127011g" }),
      live: Type.Optional(Type.Boolean({ description: "true = Abgleich anstoßen (bei count -1; einmalig)" })),
    }),
    execute: async (_id, params) => safeExecute("gisa_abrufen", async () => {
      emit({ t: "tool_call", name: "gisa_abrufen", params });
      if (!TOKEN) {
        return { content: [{ type: "text", text: "FEHLER: FI_AGENT_TOKEN nicht gesetzt — Registerabfrage verweigert" }], details: {} };
      }
      const raw = (await callFi(
        API,
        `gisa/${params.fn}`,
        params.live ? { live: "1" } : {},
        TOKEN,
        throttle,
      )) as any;
      const v = await ladeVertraege(API, TOKEN);
      const out = { ...raw, api_version: v.api_version, _vertrag: v.vertrag("gisa/{fn}") };
      const count = out?.count;
      const ok = typeof count === "number" && count >= 0;
      emit({ t: "tool_result", name: "gisa_abrufen", ok, count });
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    }),
  });

  // B2 (Blaupause Lücke 4): Namens-Diskrepanzen DETERMINISTISCH auflösen statt
  // Prompt-Hoffnung — Vorfall KONSTANT/HoRa 25.10.: firmenindex-Name ≠ Bieter-
  // Name, Auflösung über former_names (Umbenennung), nie still mismen.
  pi.registerTool({
    name: "namens_konsistenz",
    label: "Namens-Konsistenz (deterministisch)",
    description:
      "Prüft FN ↔ erwarteter Firmenname über die Suche (current + former_names). " +
      "Liefert {status: 'konsistent_direkt'|'konsistent_umbenannt'|'inkonsistent'|" +
      "'fn_nicht_gefunden', name_heute, fruehere_namen, hinweis}. Bei inkonsistent: " +
      "unsicherheit in den Bericht, NICHT selbst entscheiden.",
    parameters: Type.Object({
      fn: Type.String({ description: "Firmenbuchnummer" }),
      erwarteter_name: Type.String({ description: "Erwarteter Firmenname (z.B. Bietername)" }),
    }),
    execute: async (_id, params) => {
      emit({ t: "tool_call", name: "namens_konsistenz", params });
      let out: Record<string, unknown>;
      try {
        const raw = (await callFi(API, "search", { query: params.erwarteter_name }, TOKEN, throttle)) as any;
        const treffer = (raw?.results ?? []).find((r: any) => r.fn === params.fn);
        if (!treffer) {
          out = {
            status: "fn_nicht_gefunden",
            hinweis: `FN ${params.fn} nicht unter Namen ${JSON.stringify(params.erwarteter_name)} — Namen prüfen oder FN über andere Quelle`,
            gefundene_fns: (raw?.results ?? []).slice(0, 3).map((r: any) => r.fn),
          };
        } else if (namenGleich(treffer.name, params.erwarteter_name)) {
          out = { status: "konsistent_direkt", name_heute: treffer.name, fruehere_namen: treffer.former_names ?? [], hinweis: treffer.name === params.erwarteter_name ? undefined : "identisch bis auf Schreibweise/Punktuation" };
        } else if (Array.isArray(treffer.former_names) && treffer.former_names.includes(params.erwarteter_name)) {
          out = {
            status: "konsistent_umbenannt",
            name_heute: treffer.name,
            fruehere_namen: treffer.former_names,
            hinweis: `Umbenennung: '${params.erwarteter_name}' heißt heute '${treffer.name}' (FN ${params.fn}) — als unsicherheit dokumentieren`,
          };
        } else {
          out = {
            status: "inkonsistent",
            name_heute: treffer.name,
            fruehere_namen: treffer.former_names ?? [],
            hinweis: "FN trägt diesen Namen weder aktuell noch historisch — Zuordnung anzweifeln, unsicherheit dokumentieren",
          };
        }
        emit({ t: "tool_result", name: "namens_konsistenz", ok: out.status !== "inkonsistent", status: out.status });
      } catch (err) {
        out = { status: "fn_nicht_gefunden", hinweis: String(err).slice(0, 150) };
        emit({ t: "tool_result", name: "namens_konsistenz", ok: false });
      }
      return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
    },
  });
}
};

// ── fn_ermitteln (aus dem firmenbuch-Toolpack): FN-Auflösung deterministisch ──

export interface FnFund {
  fn: string | null;
  quelle: string;
  kandidaten?: { fn: string; quelle: string }[];
  hinweis?: string;
  /** Firmenname-Fallback (User-Regel 2026-11-20: Minimalanforderung — der
   * Firmenname steht IMMER im audit.json). fn=null + name gesetzt ⇒ der
   * Tool-Wrapper löst per firmenindex_suche (exakter Namensmatch) auf. */
  name?: string | null;
}

// Validierungsfund 26.10.: meta.fn-Werte sind teils "FN 274413 z" (Leerzeichen
// vor dem Buchstaben) — der strenge Regex matchte nicht, FN galt als unbelegt.
const FN_RE = /\b(\d{4,6})\s*([a-z])\b/g;

// Schreibkonventions-Toleranz: "m.b.H" ≡ "m.b.H." (Validierungsfund 26.10.:
// Register trägt den Schlusspunkt, Ordner nicht — keine echte Diskrepanz).
function namenGleich(a: string, b: string): boolean {
  const norm = (x: string) => x.toLowerCase().replace(/[\s.,&/-]+/g, "");
  return norm(a) === norm(b) && norm(a).length > 0;
}

export function fnErmitteln(
  project: string,
  bidder: string,
  jobFn: string | undefined,
  base: string,
): FnFund {
  if (jobFn && /^[0-9]{4,6}[a-z]$/.test(jobFn)) return { fn: jobFn, quelle: "job" };
  const kandidaten: { fn: string; quelle: string }[] = [];
  const bDir = path.join(base, project, "B", bidder);
  let meta: any = null;
  try {
    meta = JSON.parse(readFileSync(path.join(bDir, "audit.json"), "utf8")).meta;
  } catch { /* kein audit.json */ }
  if (meta && typeof meta.fn === "string") {
    const fm = meta.fn.match(FN_RE)?.[0]?.replace(/\s+/g, "") ?? "";
    if (fm) kandidaten.push({ fn: fm, quelle: "audit_meta.fn" });
  }
  try {
    const files = readDirSorted(bDir);
    const fb = files.filter((f) => /firmenbuch/i.test(f));
    for (const f of [...fb, ...files.filter((x) => !fb.includes(x))]) {
      if (!f.endsWith(".meta.json") || f.includes(".backup")) continue;
      const sc = JSON.parse(readFileSync(path.join(bDir, f), "utf8"));
      const hay = JSON.stringify(sc);
      const m = hay.match(FN_RE); // /g-Flag: Liste von Match-Strings (keine Gruppen)
      const fn_norm = m && m[0] ? m[0].replace(/\s+/g, "") : null;
      if (fn_norm && !kandidaten.some((k) => k.fn === fn_norm)) {
        kandidaten.push({ fn: fn_norm, quelle: `sidecar:${f.replace(/\.meta\.json$/, "")}` });
      }
    }
  } catch { /* dir nicht lesbar */ }
  if (kandidaten.length === 1) return { fn: kandidaten[0].fn, quelle: kandidaten[0].quelle };
  if (kandidaten.length > 1) {
    return { fn: kandidaten[0].fn, quelle: kandidaten[0].quelle, kandidaten, hinweis: "mehrere FN-Kandidaten — erste (Firmenbuch-Sidecar bevorzugt)" };
  }
  // Keine FN irgendwo — Firmenname-Fallback (steht IMMER im audit.json,
  // User-Regel 2026-11-20): Auflösung per firmenindex_suche macht der Wrapper.
  const name =
    (typeof meta?.firma?.name === "string" && meta.firma.name.trim()) ||
    (typeof meta?.bieter === "string" && meta.bieter.trim()) ||
    null;
  if (name) {
    return {
      fn: null,
      quelle: "audit_meta.firma.name",
      name,
      hinweis: "keine FN in job/audit_meta/sidecars — Firmenname aus audit.json, per firmenindex_suche auflösbar",
    };
  }
  return { fn: null, quelle: "unbelegt", hinweis: "keine FN und kein Firmenname in job/audit_meta/sidecars gefunden" };
}

function readDirSorted(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/** Firmenname → FN aus firmenindex-suche-Ergebnissen (reine Funktion).
 *
 * NUR exakter Namensmatch (namenGleich-Toleranz wie Ordner↔Register) — kein
 * fuzzy Erstbestes: „Georg Traugott GmbH“ darf nicht die Bergbahn-Löser-FN
 * liefern. Mehrere exakte Treffer mit unterschiedlicher FN ⇒ null (uneindeutig). */
export function resolveFnViaSearch(
  results: { fn?: unknown; name?: unknown }[] | null | undefined,
  name: string,
): string | null {
  const treffer = (results ?? [])
    .filter((r) => typeof r?.fn === "string" && typeof r?.name === "string" && namenGleich(r.name, name))
    .map((r) => r.fn as string);
  const eindeutig = [...new Set(treffer)];
  return eindeutig.length === 1 ? eindeutig[0] : null;
}

export function firmenbuchToolpack(cfg: FbPiKonfig): ((pi: ExtensionAPI) => void)[] {
  return [
    firmenindexTools(cfg),
    (pi: ExtensionAPI): void => {
      pi.registerTool({
        name: "fn_ermitteln",
        label: "FN ermitteln (deterministisch)",
        description:
          "Ermittelt die Firmenbuchnummer DETERMINISTISCH aus job → audit.meta.fn → " +
          "Sidecars (Firmenbuch-Auszüge zuerst) → Firmenname aus audit.meta " +
          "(firma.name/bieter) per exakter firmenindex-suche. Liefert " +
          "{fn, quelle, kandidaten?} — fn null heißt: unbelegt. NIE eine FN " +
          "aus Erinnerung behaupten; nutze IMMER dieses Tool als FN-Quelle " +
          "(quelle geht 1:1 in den Bericht).",
        parameters: Type.Object({
          project: Type.String(),
          bidder: Type.String(),
        }),
        execute: async (_id, params) => safeExecute("fn_ermitteln", async () => {
          emit({ t: "tool_call", name: "fn_ermitteln", params });
          const p = params.project?.includes("..") ? null : params.project;
          const b = params.bidder?.includes("..") ? null : params.bidder;
          let out = p && b ? fnErmitteln(p, b, undefined, cfg.tools.kontext.ofsBase) : { fn: null, quelle: "ungültige Namen" };
          if (!out.fn && out.name) {
            // Firmenname-Fallback: exakte Suche im firmenindex (User-Regel
            // 2026-11-20 — FN gehört ins audit.json, wenn nicht: Firmenname).
            const fi = cfg.tools.firmenindex;
            const token = resolveFiToken(fi.tokenEnv, fi.tokenCommand);
            try {
              const s = (await callFi(fi.apiUrl, "search", { query: out.name }, token)) as any;
              const fn = resolveFnViaSearch(s?.results, out.name);
              if (fn) {
                out = { fn, quelle: `firmenindex_suche:${out.name}`, hinweis: "FN aus exaktem Namensmatch — meta.fn war leer" };
              } else {
                out = { ...out, hinweis: `${out.hinweis ?? ""} — firmenindex-suche ohne eindeutigen exakten Treffer`.trim() };
              }
            } catch (err) {
              out = { ...out, hinweis: `${out.hinweis ?? ""} — firmenindex-suche fehlgeschlagen (${String(err).slice(0, 120)})`.trim() };
            }
          }
          emit({ t: "tool_result", name: "fn_ermitteln", ok: out.fn !== null, fn: out.fn, quelle: out.quelle });
          return { content: [{ type: "text", text: JSON.stringify(out) }], details: {} };
        }, _id, params),
      });
    },
  ];
}
