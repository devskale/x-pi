/** gliederung-cli — die Engine als Befehlszeile für bash-Agenten/pi-Skills: Zustand in einer
 *  Datei, ein JSON je Aufruf, Schleife über alle drei Gliederungsformen, Fehler als ok:false. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { gliederungCli, parseArgs } from "../src/gliederung-cli.js";

const BASE = mkdtempSync(path.join(os.tmpdir(), "xpi-cli-"));
mkdirSync(path.join(BASE, "P", "A", "md"), { recursive: true });
mkdirSync(path.join(BASE, "Q", "B", "Bieter"), { recursive: true });
writeFileSync(path.join(BASE, "P", "A", "md", "AAB.pdfplumber.md"), [
  "---", "extractor: pdfplumber", "---",
  "1. Ziel ................................... 4",
  "5. Eignung ................................ 10",
  "6. Angebote ............................... 15",
  "1. ZIEL",
  "Text.",
  "5. EIGNUNG",
  "5.1. Allgemeines",
  "x",
  "5.3. Berufliche Zuverlässigkeit",
  "y",
  "6. ANGEBOTE",
  "6.7. Inhalt und Form",
].join("\n"));
writeFileSync(path.join(BASE, "P", "A", "AAB.pdf"), "%PDF");
writeFileSync(path.join(BASE, "Q", "B", "Bieter", "Gesamt.md"), "Firmenbuchauszug\nFN 1\n\nStrafregister\nkeine Eintragung");

process.env.X_PI_OFS_BASE = BASE;
const STATE = path.join(BASE, "state", "aab.json");
const STATE_B = path.join(BASE, "state", "sammel.json");

async function cli(args: string[]): Promise<{ code: number; json: any; lines: string[] }> {
  const lines: string[] = [];
  const code = await gliederungCli(args, (z) => lines.push(z));
  const first = lines[0] ?? "";
  return { code, json: first.startsWith("{") ? JSON.parse(first) : null, lines };
}

test.after(() => rmSync(BASE, { recursive: true, force: true }));

test("parseArgs: --key value, --flag, unbekannte Option ist Fehler", () => {
  assert.deepEqual(parseArgs(["--a", "1", "--flag", "--b", "x"], ["a", "flag", "b"]), { a: "1", flag: true, b: "x" });
  assert.throws(() => parseArgs(["--c"], ["a"]), /unbekannte Option --c/);
  assert.throws(() => parseArgs(["ohne"], []), /unerwartetes Argument/);
});

test("Schleife nummeriert: verzeichnis (geplant) → markieren ×3 → abschliessen → text", async () => {
  const v = await cli(["verzeichnis", "--project", "P", "--datei", "AAB.pdf", "--state", STATE]);
  assert.equal(v.code, 0, v.lines[0]);
  assert.equal(v.json.zeilen_gesamt, 12);
  assert.equal(v.json.frontmatter_zeilen, 3);
  assert.deepEqual(v.json.geplant, { anzahl: 3, titel: ["Ziel", "Eignung", "Angebote"], nummern: ["1", "5", "6"], quelle: "verzeichnis" });
  assert.ok(existsSync(STATE), "Zustand angelegt");
  assert.match(v.json.hinweis, /nummer_im_dokument/);

  const falsch = await cli(["markieren", "--state", STATE, "--zeile", "7", "--nummer", "5"]);
  assert.equal(falsch.code, 1);
  assert.match(falsch.json.fehler, /führt das Verzeichnis 1/);

  for (const [zeile, nummer] of [["4", "1"], ["6", "5"], ["11", "6"]] as const) {
    const m = await cli(["markieren", "--state", STATE, "--zeile", zeile, "--nummer", nummer, "--typ", "eignung"]);
    assert.equal(m.code, 0, m.lines[0]);
    assert.equal(m.json.ok, true);
  }
  const zuviel = await cli(["markieren", "--state", STATE, "--zeile", "5", "--nummer", "7"]);
  assert.equal(zuviel.code, 1);
  assert.match(zuviel.json.fehler, /schon markiert/);

  const a = await cli(["abschliessen", "--state", STATE]);
  assert.equal(a.code, 0);
  assert.deepEqual(a.json.sektionen.map((s: any) => `${s.nummer}:${s.zeile_start}-${s.zeile_end}`), ["1:4-5", "5:6-10", "6:11-12"]);
  assert.deepEqual(a.json.sektionen[1].kinder.map((k: any) => k.nummer), ["5.1", "5.3"]);
  assert.equal(a.json.unsicherheiten.length, 0);

  const t = await cli(["text", "--state", STATE, "--nummer", "5", "--zeilennummern", "--max-zeichen", "40"]);
  assert.equal(t.code, 0);
  assert.equal(t.json.gekuerzt, true);
  assert.ok(t.json.text.startsWith("L6 | 5. EIGNUNG\nL7 | 5.1. Allgemeines"));
  assert.equal((await cli(["text", "--state", STATE, "--nummer", "9"])).code, 1);
});

test("Schleife lose Aneinanderreihung (B-Verzeichnis): lesen mit Zeilennummern → planen → markieren per Titel", async () => {
  const lesen = await cli(["lesen", "--project", "Q", "--bidder", "Bieter", "--datei", "Gesamt.md", "--zeile-von", "4", "--zeile-bis", "5"]);
  assert.equal(lesen.code, 0);
  assert.equal(lesen.json.text, "L4 | Strafregister\nL5 | keine Eintragung");
  assert.equal(lesen.json.zeilen_gesamt, 5);

  const v = await cli(["verzeichnis", "--project", "Q", "--bidder", "Bieter", "--datei", "Gesamt.md", "--state", STATE_B]);
  assert.equal(v.json.geplant, null, "keine Kandidaten → Agent plant");
  const p = await cli(["planen", "--state", STATE_B, "--anzahl", "2", "--titel", "Firmenbuchauszug|Strafregister"]);
  assert.equal(p.json.geplant.quelle, "agent");
  assert.equal((await cli(["markieren", "--state", STATE_B, "--zeile", "4", "--titel", "Strafregister"])).code, 1, "Reihenfolge: 1 fehlt");
  assert.equal((await cli(["markieren", "--state", STATE_B, "--zeile", "1", "--titel", "Firmenbuchauszug"])).code, 0);
  assert.equal((await cli(["markieren", "--state", STATE_B, "--zeile", "4", "--titel", "Strafregister", "--typ", "urkunde"])).code, 0);
  const a = await cli(["abschliessen", "--state", STATE_B]);
  assert.deepEqual(a.json.sektionen.map((s: any) => `${s.nummer}:${s.titel}:${s.zeile_start}-${s.zeile_end}:${s.typ}`), ["1:Firmenbuchauszug:1-3:neutral", "2:Strafregister:4-5:urkunde"]);
  const zustand = JSON.parse(readFileSync(STATE_B, "utf8"));
  assert.equal(zustand.bidder, "Bieter");
});

test("Fehler: fehlende Option, unbekannter Befehl, Zustand ohne verzeichnis, Dokument fehlt", async () => {
  const r1 = await cli(["markieren", "--zeile", "1"]);
  assert.equal(r1.code, 1);
  assert.match(r1.json.fehler, /--state fehlt/);
  const r2 = await cli(["nix"]);
  assert.equal(r2.code, 1);
  assert.match(r2.json.fehler, /unbekannter Befehl: nix/);
  const r3 = await cli(["abschliessen", "--state", path.join(BASE, "gibt-es-nicht.json")]);
  assert.match(r3.json.fehler, /Zustand nicht lesbar/);
  const r4 = await cli(["verzeichnis", "--project", "P", "--datei", "fehlt.pdf", "--state", STATE + "x"]);
  assert.equal(r4.code, 1);
  assert.match(r4.json.fehler, /kein lesbarer \.md-Zwilling/);
  const r5 = await cli(["markieren", "--state", STATE + "x", "--zeile", "abc"]);
  assert.match(r5.json.fehler, /--state fehlt|Zustand nicht lesbar/);
  const help = await cli(["help"]);
  assert.equal(help.code, 0);
  assert.match(help.lines.join("\n"), /abschliessen --state S/);
});

test("Echter Prozess: help über node --import tsx", () => {
  const r = spawnSync(process.execPath, ["--import", "tsx", "src/gliederung-cli.ts", "help"], { encoding: "utf8", cwd: path.resolve(import.meta.dirname, "..") });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /gliederung-cli/);
});
