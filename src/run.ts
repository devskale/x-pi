/** fb-pi CLI — Job-JSON → pi-Session (inMemory) → Mission (datengetrieben) → Bericht.
 * Alles Betriebsparameter kommt aus src/konfig.ts (ENV > x-pi.config.json > Defaults).
 * Missionen: registry lädt missionen/*.config.json — neue Mission ohne Codeänderung. */

import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { emit } from "./protokoll.js";
import { edgeProviderConfig, resolveGatewayToken } from "./provider.js";

import { kontextTools } from "./tools/kontext.js";
import { gliederungTools } from "./tools/gliederungTools.js";
import { statusTool } from "./tools/status.js";
import { schreibenTool } from "./tools/schreiben.js";
import { ladeKonfig } from "./konfig.js";
import { validiereBericht } from "./bericht.js";
import { BERICHT_WERKZEUG, berichtTool } from "./tools/bericht.js";
import { firmenbuchToolpack } from "./toolpacks/firmenbuch.js";
import { kriterienToolpack } from "./toolpacks/kriterien.js";
import { missionsLoaderOptionen } from "./missionen/loader.js";
import { WATCHDOG_DEFAULTS, installFetchWatchdog } from "./watchdog.js";
import { mitSchleifensperre } from "./wiederholung.js";
import { isMissionJob, ladeMissionen } from "./missionen/registry.js";

// Versions-Drift vermeiden (Vorfall: run.ts sagte 0.2.0 während package.json
// längst 0.3.0 war): EINE Quelle — package.json.
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

/** Wie oft bei einer leeren Modellantwort nachgesetzt wird, bevor der Lauf als leer gilt. */
export const LEER_VERSUCHE = 2;

function parseArgs(argv: string[]): { selftest: boolean; jobJson: string | null } {
  const selftest = argv.includes("--selftest");
  let jobJson: string | null = null;
  const i = argv.indexOf("--job");
  if (i !== -1 && argv[i + 1]) jobJson = argv[i + 1];
  // --job-b64: base64-kodiertes Job-JSON — die robotni-Substitution shlex-
  // splittet ${param} mit Leerzeichen (JSON/Multiword-Bieter zerreißen);
  // base64 ist space-frei und überlebt jede Shell-Substitution.
  const b = argv.indexOf("--job-b64");
  if (b !== -1 && argv[b + 1]) {
    jobJson = Buffer.from(argv[b + 1]!, "base64").toString("utf8");
  }
  return { selftest, jobJson };
}

async function main(): Promise<number> {
  const { selftest, jobJson } = parseArgs(process.argv.slice(2));
  if (!selftest && !jobJson) {
    process.stderr.write("usage: x-pi --selftest | fb-pi --job '<json>'\n");
    return 2;
  }

  const cfg = ladeKonfig();
  const missionen = ladeMissionen(cfg.missionen.dir);

  // Gateway-Token VOR Session-Erzeugung resolven (Provider liest $ENV beim Call)
  const token = resolveGatewayToken(cfg.provider.tokenEnv, cfg.provider.tokenCommand);
  process.env[cfg.provider.tokenEnv] = token;

  const job = selftest
    ? { project: "arbeitsschuhe-selftest", bidder: "Georg Traugott GmbH", fakt: "gf_stand" }
    : JSON.parse(jobJson!);
  if (!isMissionJob(job) || !missionen.has(job.fakt)) {
    emit({ t: "error", code: "unknown_mission_or_job", fakt: (job as any)?.fakt, verfuegbar: [...missionen.keys()] });
    return 2;
  }
  const mission = missionen.get(job.fakt)!;
  // Vor dem ersten Modellaufruf: Liegt der Auftrag nicht im Datenordner, scheitert jedes Lese-Werkzeug, und das
  // Modell rät bis zum Zeitlimit Schreibweisen des Projektnamens (2026-12-17: 32 Fehlaufrufe in 240 s).
  const ordner = path.join(cfg.tools.kontext.ofsBase, job.project, ...(job.bidder ? ["B", job.bidder] : []));
  if (!selftest && !existsSync(ordner)) {
    emit({ t: "error", code: "auftrag_nicht_im_datenordner", ordner });
    return 1;
  }

  // Drift-Canary (Issue fb-agent-firmenindex-api-churn #3): vertraege-Verträge
  // am lebenden Index prüfen — Schema-Abweichung JETZT melden, nicht erst aus
  // kaputter Produktion erfahren. Non-fatal: der Lauf geht weiter.
  try {
    const { firmenindexVertragsCanary } = await import("./toolpacks/firmenbuch.js");
    const canary = await firmenindexVertragsCanary(cfg);
    if (!canary.ok) {
      emit({ t: "error", code: "firmenindex_vertraege_drift", fehlt: canary.fehlt, api_version: canary.api_version });
    }
  } catch (err) {
    emit({ t: "error", code: "firmenindex_canary_fehler", fehler: String(err).slice(0, 200) });
  }

  // Werkzeugoberfläche je Mission: Kern-Familien + Toolpacks (Konfig, keine Hardcodings).
  // Eine Mission führt nur die Werkzeuge mit, die sie braucht — jedes zusätzliche Schema
  // ist eine Schema-Kompatibilitätsfläche (2026-12-01: gemini lehnt patternProperties ab,
  // das lag im Schreib-Werkzeug, das dok_gliederung nie aufruft).
  const KERN: Record<string, () => ((pi: any) => void)[]> = {
    status: () => [statusTool],
    kontext: () => [kontextTools(cfg)],
    gliederung: () => [gliederungTools(cfg)],
    schreiben: () => [schreibenTool(cfg, VERSION)],
  };
  const TOOLPACKS: Record<string, (c: typeof cfg) => ((pi: any) => void)[]> = {
    firmenbuch: firmenbuchToolpack,
    kriterien: kriterienToolpack,
  };
  const werkzeugNamen = mission.werkzeuge ?? Object.keys(KERN);
  const unbekannt = werkzeugNamen.filter((name) => !(name in KERN));
  if (unbekannt.length > 0) {
    emit({ t: "error", code: "werkzeuge_unavailable", wanted: unbekannt, verfuegbar: Object.keys(KERN) });
    return 1;
  }
  const toolpackNamen = mission.toolpacks ?? cfg.toolpacks;
  const toolpackFactories = toolpackNamen.flatMap((name) => TOOLPACKS[name]?.(cfg) ?? []);
  if (toolpackFactories.length === 0 && toolpackNamen.length > 0) {
    emit({ t: "error", code: "toolpacks_unavailable", wanted: toolpackNamen });
    return 1;
  }
  // Schleifensperre um alle Werkzeuge: derselbe Aufruf läuft höchstens cfg.lauf.gleicheAufrufe-mal; nach ebenso vielen
  // gesperrten Aufrufen wird der Lauf angehalten und zum Abschluss aufgefordert (statt bis zum Zeitlimit zu kreisen).
  let anhalten: (() => void) | null = null;
  let angehalten = false;
  const extensionFactories = mitSchleifensperre([
    ...werkzeugNamen.flatMap((name) => KERN[name]!()),
    ...toolpackFactories,
    ...(mission.bericht.schema ? [berichtTool(mission)] : []),
  ], {
    erlaubt: cfg.lauf.gleicheAufrufe,
    beiSperre: (_werkzeug, gesperrt) => {
      if (gesperrt >= cfg.lauf.gleicheAufrufe && !angehalten) {
        angehalten = true;
        emit({ t: "error", code: "schleife_angehalten", gesperrt, weiter: true });
        anhalten?.(); // nicht abwarten: abort() wartet auf das Ende dieses Werkzeugaufrufs
      }
    },
  });

  // Isoliert: keine Extensions/Skills/Vorlagen/AGENTS.md der aufrufenden Person — der
  // Missionsprompt ist die ganze Anweisung, die Werkzeuge kommen inline (missionsLoaderOptionen).
  const loader = new DefaultResourceLoader(
    missionsLoaderOptionen({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      systemPrompt: mission.systemPrompt,
      extensionFactories,
    }),
  );
  await loader.reload();

  // Job-Modell (A/B-Vergleiche, Playground) schlägt das Konfig-Modell; ID bleibt der Provider.
  const modelId = typeof job.model === "string" && job.model.trim() ? job.model.trim() : cfg.provider.model;
  const modelRuntime = await ModelRuntime.create();
  modelRuntime.registerProvider(cfg.provider.id, edgeProviderConfig(cfg, modelId === cfg.provider.model ? [] : [modelId]));
  const model = modelRuntime.getModel(cfg.provider.id, modelId);
  if (!model) {
    emit({ t: "error", code: "model_not_registered", provider: cfg.provider.id, model: modelId });
    return 1; // harter Fehler, kein stiller Fallback
  }

  // Streaming-Modelle melden sich in Sekunden: ohne Byte innerhalb der Frist gilt der Aufruf
  // als gewedged und wird abgebrochen (X_PI_WATCHDOG_IDLE_MS / X_PI_WATCHDOG_MAX_MS).
  const zahlAusEnv = (name: string, fallback: number): number => {
    const raw = process.env[name]?.trim();
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  installFetchWatchdog({
    idleMs: zahlAusEnv("X_PI_WATCHDOG_IDLE_MS", WATCHDOG_DEFAULTS.idleMs),
    maxMs: zahlAusEnv("X_PI_WATCHDOG_MAX_MS", WATCHDOG_DEFAULTS.maxMs),
    onStall: (info) => emit({ t: "error", code: "call_stalled", grund: info.grund, laufe_ms: info.laufe_ms }),
  });

  const { session } = await createAgentSession({
    resourceLoader: loader,
    modelRuntime,
    model,
    thinkingLevel: cfg.provider.thinking,
    noTools: "builtin", // Built-ins aus — Extension-Tools bleiben (nicht "all"!)
    sessionManager: SessionManager.inMemory(),
  });

  anhalten = () => void session.abort();
  const t0 = Date.now();
  let usage: unknown = null;
  let seit = t0;
  const unsubscribe = session.subscribe((event: any) => {
    if (event?.type === "message_start") seit = Date.now();
    if (event?.type === "auto_retry_start") {
      emit({ t: "error", code: "modell_wiederholt", versuch: event.attempt, warten_ms: event.delayMs, fehler: String(event.errorMessage ?? "").slice(0, 200), weiter: true });
    }
    if (event?.type === "message_end" && event.message?.usage) {
      usage = event.message.usage;
      emit({ t: "modellantwort", dauer_s: Number(((Date.now() - seit) / 1000).toFixed(1)), ende: event.message.stopReason, ein: event.message.usage.input, aus: event.message.usage.output });
    }
  });

  (globalThis as any).__fbpi_job_id = `${job.project}@${job.bidder ?? "A"}@${Date.now()}`;
  emit({
    t: "job_start",
    agent: `x-pi@${VERSION}`,
    mission: job.fakt,
    mission_name: mission.name,
    job,
    model: {
      provider: cfg.provider.id,
      id: modelId,
      thinking: cfg.provider.thinking,
      baseUrl: cfg.provider.baseUrl.replace(/^https?:\/\//, "").split("/")[0],
    },
    schreiben: mission.schreiben.enabled,
  });

  try {
    try {
      await session.prompt(mission.userPrompt(job));
    } catch (err) {
      if (!angehalten) throw err; // angehalten von der Schleifensperre: weiter zum Abschluss
    }
    if (angehalten) {
      await session.prompt(mission.bericht.schema
        ? `Schließ jetzt ab: Ruf ${BERICHT_WERKZEUG} mit dem auf, was du gefunden hast; Offenes nennst du als Unsicherheit.`
        : `Schließ jetzt ab: Antworte mit dem verlangten Abschluss-JSON aus dem, was du gefunden hast; Offenes nennst du als Unsicherheit.`);
    }
    // Leere Modellantwort mitten in der Arbeit (Billig-Modelle, Gateway-503 als leerer
    // Stream): bis zu LEER_VERSUCHE mal „Weiter“ — danach gilt der Lauf als leer.
    for (let versuch = 1; versuch <= LEER_VERSUCHE && !session.getLastAssistantText()?.trim(); versuch++) {
      emit({ t: "error", code: "leere_antwort", versuch, weiter: true });
      await session.prompt(`Weiter: Setze die Mission ${mission.fakt} fort, wo du aufgehört hast. Schließe mit dem verlangten Abschluss-JSON.`);
    }
    if (mission.bericht.schema && !("__xpi_maschinen_ergebnis" in globalThis)) {
      emit({ t: "error", code: "bericht_nicht_abgegeben", weiter: true });
      await session.prompt(`Schließ jetzt ab: Ruf ${BERICHT_WERKZEUG} mit dem auf, was du gefunden hast.`);
    }
    // Maschinen-Bericht (vom Abschluss-Werkzeug gesetzt) schlägt den Modelltext: kleine
    // Modelle tippen das Abschluss-JSON unvollständig oder gar nicht ab (2026-12-01:
    // gemini lieferte 8/11 markiert, dann einen leeren Stream).
    const maschinenBericht = (globalThis as Record<string, unknown>).__xpi_maschinen_ergebnis as Record<string, unknown> | undefined;
    const modellText = session.getLastAssistantText();
    const antwort = maschinenBericht ? JSON.stringify(maschinenBericht) : modellText;
    emit({ t: "bericht", text: antwort, quelle: maschinenBericht ? "werkzeug" : "modell", modell_text_laenge: modellText?.length ?? 0 });
    const validiert = validiereBericht(antwort, mission);
    emit({ t: "bericht_valid", ok: validiert.ok, fehler: validiert.fehler || undefined });
    const bericht_ok = validiert.ok;
emit({ t: "usage", ...((usage as object) ?? {}) });
    emit({ t: "job_end", ok: bericht_ok, elapsed_s: Number(((Date.now() - t0) / 1000).toFixed(1)) });
    return bericht_ok ? 0 : 1; // invalid Bericht = fehlgeschlagener Lauf
  } catch (err) {
    emit({ t: "job_end", ok: false, error: String(err).slice(0, 300) });
    return 1;
  } finally {
    unsubscribe();
    session.dispose();
  }
}

main().then((rc) => process.exit(rc), (err) => {
  emit({ t: "fatal", error: String(err).slice(0, 300) });
  process.exit(1);
});
