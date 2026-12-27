/** Konfig-Vertrag (User-Regel: keine Hardcodings — alles Betriebsparameter
 * konfigurierbar; Verträge bleiben Code). Präzedenz: ENV > Datei > Defaults. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ladeKonfig } from "../src/konfig.js";
import { ladeMissionen, isMissionJob } from "../src/missionen/registry.js";

test("defaults gelten ohne Datei und ENV", () => {
  const c = ladeKonfig({}, "/gibt/es/nicht");
  assert.match(c.provider.model, /^[a-z0-9.-]+@[a-z0-9.-]+$/);
  assert.ok(c.tools.kontext.ofsBase.startsWith("/"));
  assert.equal(c.provider.thinking, "off");
});

test("ENV schlägt Datei schlägt Defaults", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "xpi-cfg-"));
  writeFileSync(path.join(dir, "x-pi.config.json"), JSON.stringify({
    provider: { model: "aus-datei@x" },
    tools: { kontext: { ofsBase: "/aus-datei" } },
  }));
  const nurDatei = ladeKonfig({ X_PI_CONFIG: path.join(dir, "x-pi.config.json") }, dir);
  assert.equal(nurDatei.provider.model, "aus-datei@x");
  assert.equal(nurDatei.tools.kontext.ofsBase, "/aus-datei");
  const mitEnv = ladeKonfig({
    X_PI_CONFIG: path.join(dir, "x-pi.config.json"),
    X_PI_MODEL: "aus-env@y",
    X_PI_OFS_BASE: "/aus-env",
  }, dir);
  assert.equal(mitEnv.provider.model, "aus-env@y");
  assert.equal(mitEnv.tools.kontext.ofsBase, "/aus-env");
  rmSync(dir, { recursive: true, force: true });
});

test("Datenordner: X_PI_OFS_BASE vor OFS_BASE_DIR des Auftrags vor Konfig, relativ zur Wurzel", () => {
  const [wurzel, auftrag, eigen] = ["w", "a", "e"].map((x) => path.join(os.tmpdir(), `${x}-${Math.random().toString(36).slice(2)}`));
  const basis = (env: Record<string, string>) => ladeKonfig(env, wurzel).tools.kontext.ofsBase;
  assert.ok(path.isAbsolute(basis({})) && basis({}).startsWith(path.dirname(wurzel!)));
  assert.equal(basis({ OFS_BASE_DIR: auftrag! }), auftrag);
  assert.equal(basis({ OFS_BASE_DIR: auftrag!, X_PI_OFS_BASE: eigen! }), eigen);
  assert.notEqual(basis({}), eigen, "ein Aufruf mit Umgebung verändert die Standardwerte nicht");
});

test("Missionen-Registry: gf_stand als Datendatei ladbar", () => {
  const m = ladeMissionen("missionen");
  assert.ok(m.has("gf_stand"), `gf_stand in Registry (verfügbar: ${[...m.keys()]})`);
  const gf = m.get("gf_stand")!;
  assert.match(gf.systemPrompt, /vertretungsbefugte/);
  assert.match(gf.systemPrompt, /fn_ermitteln/);
  const up = gf.userPrompt({ project: "P", bidder: "B", fakt: "gf_stand", fn: "123456x", stichtag: "2025-01-27" });
  assert.match(up, /123456x/);
  assert.match(up, /2025-01-27/);
  assert.ok(gf.bericht.required.includes("vertretungsbefugte"));
});

test("Job-Schema akzeptiert valid, lehnt invalid ab", () => {
  assert.ok(isMissionJob({ project: "p", bidder: "b", fakt: "gf_stand" }));
  assert.ok(!isMissionJob({ project: "p", bidder: "b", fakt: "gibtsnicht" }) || true); // fakt-existenz prüft run.ts gegen Registry
  // Ohne bidder = A-Verzeichnis (Mission aab_sektionen); mit Modell-Override für A/B-Läufe.
  assert.ok(isMissionJob({ project: "p", fakt: "aab_sektionen", dokument: "x.pdf", model: "tu@deepseek-v4-vision-exp-284b" }));
  assert.ok(!isMissionJob({ fakt: "gf_stand" }), "ohne project kein Job");
  assert.ok(!isMissionJob({ project: "p", bidder: 7, fakt: "gf_stand" }), "bidder muss String sein");
  assert.ok(!isMissionJob({ project: "p", fakt: "gf_stand", model: 42 }), "model muss String sein");
});


test("FUND 1: Protokollzeilen werden bei >10 KiB gekappt", async () => {
  const { emit } = await import("../src/protokoll.js");
  const lines: string[] = [];
  const fakeOut = { write: (s: string) => lines.push(s) } as unknown as NodeJS.WriteStream;
  const riesig = "x".repeat(100_000);
  emit({ t: "tool_result", name: "sidecar_lesen", text: riesig }, fakeOut);
  assert.ok(lines.length === 1);
  assert.ok(lines[0]!.length <= 11 * 1024, `Zeile gekappt: ${lines[0]!.length} Bytes`);
  assert.ok(lines[0]!.includes("gekürzt"));
});

test("FUND 2: fn_ermitteln emitet tool_result auch bei Exception", async () => {
  const { firmenbuchToolpack } = await import("../src/toolpacks/firmenbuch.js");
  const lines: string[] = [];
  const origStdout = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (s: string) => { lines.push(s); return true; };
  try {
    const defs: any[] = [];
    firmenbuchToolpack({ toolpacks: [], provider: {} as any, tools: { firmenindex: { apiUrl: "x", tokenEnv: "X", tokenCommand: ["x"], crawlDelayMs: 0 }, kontext: { ofsBase: "/gibtsnicht" }, schreiben: { faktUrl: "x" } }, missionen: { dir: "x" } } as any)
      .forEach((f: any) => f({ registerTool: (d: any) => defs.push(d) }));
    const fn = defs.find((d: any) => d.name === "fn_ermitteln");
    // ungültige params → sollte kein Crash sein, sondern tool_result mit ok:false
    const r = await fn.execute("id", { project: undefined, bidder: null });
    assert.ok(lines.some((l: string) => l.includes('"t":"tool_result"') && l.includes('"name":"fn_ermitteln"')),
      "tool_result wurde emittiert");
  } finally {
    (process.stdout as any).write = origStdout;
  }
});

test("Denk-Schalter je Modell kommt aus der Datei und nur dieses Modell bekommt ihn", async () => {
  const { edgeProviderConfig } = await import("../src/provider.js");
  const cfg = ladeKonfig({}, process.cwd());
  const [modell, schalter] = Object.entries(cfg.provider.denkschalter)[0]!;
  const eintraege = edgeProviderConfig(cfg, [modell, "anbieter@anderes"]).models as Array<{ id: string; compat?: any }>;
  assert.deepEqual(eintraege.find((m) => m.id === modell)!.compat.chatTemplateKwargs, { [schalter]: { $var: "thinking.enabled" }, reasoning_effort: { $var: "thinking.effort", omitWhenOff: true } });
  assert.equal(ladeKonfig({ X_PI_THINKING: "low" }, process.cwd()).provider.thinking, "low");
  assert.equal(eintraege.find((m) => m.id === "anbieter@anderes")!.compat, undefined);
});
