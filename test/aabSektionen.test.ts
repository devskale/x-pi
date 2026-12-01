/** Mission aab_sektionen + Dokument-Leser — hermetisch (kein LLM, kein Netz):
 *  Registry/Prompt-Vertrag, Job ohne Bieter (A-Verzeichnis), Zeilennummern als
 *  Adressenbasis, Zeilenfenster, Seitenpfad mit durchlaufenden Nummern, Fehlerfälle. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { ladeKonfig } from "../src/konfig.js";
import { isMissionJob, ladeMissionen } from "../src/missionen/registry.js";
import { validiereBericht } from "../src/bericht.js";
import { kontextTools } from "../src/tools/kontext.js";
import {
  MAX_ZEILEN_UNGEPAGED,
  type Dokument,
  dokumentFenster,
  leseDokument,
  safeSegment,
  seitenMarkierungen,
} from "../src/tools/dokument.js";

// ── Bestand: ein Projekt mit AAB im A-Verzeichnis (zwei Parser-Zwillinge) und einem Bieter-Dok ──

const BASE = mkdtempSync(path.join(os.tmpdir(), "xpi-aab-"));
const A_MD = path.join(BASE, "Brandschutzschaum", "A", "md");
mkdirSync(A_MD, { recursive: true });
mkdirSync(path.join(BASE, "Brandschutzschaum", "B", "Traugott"), { recursive: true });
const AAB = [
  "---",
  "parser: pdfplumber",
  "---",
  "1. ZIEL UND GEGENSTAND",
  "Text des ersten Abschnitts.",
  "2. AUFTRAGGEBER",
  "<!-- page 2 -->",
  "Wiener Wohnen.",
  "3. VERGABEVERFAHREN",
  "3.3. Ausschreibungsunterlagen",
  "Beilage 01, Beilage 02.",
].join("\n");
writeFileSync(path.join(A_MD, "2024_11004_AAB_EV.pdfplumber.md"), AAB);
writeFileSync(path.join(A_MD, "2024_11004_AAB_EV.docling.md"), "---\nparser: docling\n---\nzu kurz");
writeFileSync(path.join(BASE, "Brandschutzschaum", "A", "2024_11004_AAB_EV.pdf"), "%PDF");
writeFileSync(path.join(BASE, "Brandschutzschaum", "B", "Traugott", "Preisblatt.md"), "Pos 1 | 10,00\nPos 2 | 20,00");

test.after(() => rmSync(BASE, { recursive: true, force: true }));

// ── Mission (Daten) ──────────────────────────────────────────────────────────

test("Mission aab_sektionen: geladen, liest mit Zeilennummern, schreibt nicht", () => {
  const m = ladeMissionen("missionen").get("aab_sektionen");
  assert.ok(m, "aab_sektionen in Registry");
  assert.match(m.systemPrompt, /mit_zeilennummern/);
  assert.match(m.systemPrompt, /zeile_start/);
  assert.match(m.systemPrompt, /Inhaltsverzeichnis zählt NICHT/);
  assert.match(m.systemPrompt, /Nur die oberste Ebene/);
  assert.match(m.systemPrompt, /"typ": "eignung"/);
  assert.equal(m.schreiben.enabled, false, "Sektionsmarkierer ist rein lesend");
  assert.deepEqual(m.bericht.required, ["datei", "zeilen_gesamt", "sektionen", "quelle", "unsicherheiten"]);
});

test("Job ohne bidder (A-Verzeichnis) ist gültig; userPrompt füllt Projekt und Dokument", () => {
  const job = { fakt: "aab_sektionen", project: "Brandschutzschaum", dokument: "2024_11004_AAB_EV.pdf", model: "tu@deepseek-v4-vision-exp-284b" };
  assert.ok(isMissionJob(job));
  const m = ladeMissionen("missionen").get("aab_sektionen")!;
  const up = m.userPrompt(job);
  assert.match(up, /Projekt "Brandschutzschaum"/);
  assert.match(up, /Dokument: 2024_11004_AAB_EV\.pdf/);
  assert.match(ladeMissionen("missionen").get("aab_sektionen")!.userPrompt({ fakt: "aab_sektionen", project: "P" }), /Dokument: FEHLT/);
});

test("Bericht-Vertrag: vollständiger Bericht gültig, ohne sektionen abgelehnt", () => {
  const m = ladeMissionen("missionen").get("aab_sektionen")!;
  const gut = 'Fertig.\n```json\n{"datei":"2024_11004_AAB_EV.pdfplumber.md","zeilen_gesamt":8,"sektionen":[{"nummer":"1","titel":"ZIEL UND GEGENSTAND","zeile_start":4,"typ":"neutral"}],"quelle":"aab_sektionen: x","unsicherheiten":[]}\n```';
  const v = validiereBericht(gut, m);
  assert.equal(v.ok, true);
  assert.equal((v.bericht as any).sektionen[0].zeile_start, 4);
  assert.equal(validiereBericht('```json\n{"datei":"x","zeilen_gesamt":9,"quelle":"q","unsicherheiten":[]}\n```', m).ok, false);
  assert.match(validiereBericht('```json\n{"datei":"x"}\n```', m).fehler ?? "", /sektionen|quelle/);
});

test("Provider: Job-Modell wird als eigener Modelleintrag registriert (sonst model_not_registered)", async () => {
  const { edgeProviderConfig } = await import("../src/provider.js");
  const cfg = ladeKonfig({}, "/gibt/es/nicht");
  const base = edgeProviderConfig(cfg) as any;
  assert.deepEqual(base.models.map((m: any) => m.id), [cfg.provider.model], "ohne Override unverändert");
  const mit = edgeProviderConfig(cfg, ["tu@deepseek-v4-vision-exp-284b", cfg.provider.model, " "]) as any;
  assert.deepEqual(mit.models.map((m: any) => m.id), [cfg.provider.model, "tu@deepseek-v4-vision-exp-284b"]);
  assert.equal(mit.models[1].contextWindow, cfg.provider.contextWindow);
});

// ── Dokument-Leser ───────────────────────────────────────────────────────────

test("leseDokument: ohne bidder → A/, längster Markdown-Zwilling gewinnt, Frontmatter weg", () => {
  const doc = leseDokument(BASE, { project: "Brandschutzschaum", datei: "2024_11004_AAB_EV.pdf" });
  assert.equal(doc.verzeichnis, "A");
  assert.equal(doc.datei, "2024_11004_AAB_EV.pdfplumber.md");
  assert.equal(doc.parser, "pdfplumber");
  assert.ok(!doc.text.startsWith("---"), "Frontmatter ist Parse-Stempel, kein Inhalt");
  assert.ok(doc.text.startsWith("1. ZIEL"));
  assert.equal(doc.text.split("\n").length, 8);
  assert.equal(doc.frontmatter_zeilen, 3, "drei Zeilen Parse-Stempel abgestreift — Zeilennummern gelten danach");
});

test("leseDokument: mit bidder → B/<bidder>/ (Bestand unverändert), .md direkt", () => {
  const doc = leseDokument(BASE, { project: "Brandschutzschaum", bidder: "Traugott", datei: "Preisblatt.md" });
  assert.equal(doc.verzeichnis, "B");
  assert.ok(doc.text.startsWith("Pos 1"));
});

test("leseDokument: Fehlerfälle und Pfad-Sicherheit", () => {
  assert.throws(() => leseDokument(BASE, { project: "Brandschutzschaum", datei: "gibt-es-nicht.pdf" }), /kein lesbarer \.md-Zwilling/);
  assert.throws(() => leseDokument(BASE, { project: "../etc", datei: "x.pdf" }), /ungültiger Projektname/);
  assert.throws(() => leseDokument(BASE, { project: "Brandschutzschaum", bidder: "../../etc", datei: "x.pdf" }), /ungültige Namen/);
  assert.equal(safeSegment("ok"), "ok");
  assert.equal(safeSegment("a/b"), null);
  assert.equal(safeSegment(".."), null);
});

test("dokumentFenster: Zeilennummern sind 1-basiert und gelten für das ganze Dokument", () => {
  const doc = leseDokument(BASE, { project: "Brandschutzschaum", datei: "2024_11004_AAB_EV.pdf" });
  const alles = dokumentFenster(doc, { project: "Brandschutzschaum", datei: "x.pdf", mit_zeilennummern: true });
  assert.ok(alles.text.startsWith("L1 | 1. ZIEL UND GEGENSTAND"));
  assert.ok(alles.text.includes("\nL3 | 2. AUFTRAGGEBER"));
  assert.ok(alles.text.includes("\nL8 | Beilage 01"));
  assert.match(alles.kopf, /Zeile 1–8 von 8/);
  assert.equal(alles.details.zeilen_gesamt, 8);
  assert.equal(alles.details.frontmatter_zeilen, 3);
  assert.match(alles.kopf, /NACH dem Frontmatter \(3 Zeilen/);
  assert.equal(alles.details.gekuerzt, false);

  const fenster = dokumentFenster(doc, { project: "p", datei: "x", zeile_von: 5, zeile_bis: 7, mit_zeilennummern: true });
  assert.equal(fenster.text, "L5 | Wiener Wohnen.\nL6 | 3. VERGABEVERFAHREN\nL7 | 3.3. Ausschreibungsunterlagen");
  assert.match(fenster.kopf, /Zeile 5–7 von 8/);
  // Zeilenfenster ohne Nummern: reiner Text (wörtliche Tabellen wie bisher).
  assert.equal(dokumentFenster(doc, { project: "p", datei: "x", zeile_von: 5, zeile_bis: 5, mit_zeilennummern: false }).text, "Wiener Wohnen.");
});

test("dokumentFenster: ungepagt ohne Nummern bleibt roher Text (Mission preis_check), mit Deckel", () => {
  const mk = (text: string): Dokument => ({ text, datei: "x.md", parser: "md", verzeichnis: "A", frontmatter_zeilen: 0 });
  const doc = mk("a".repeat(50));
  const r = dokumentFenster({ ...doc, text: "x".repeat(45_000) }, { project: "p", datei: "x.md" });
  assert.equal(r.kopf, "", "kein Kopf — der Text beginnt mit dem Dokument");
  assert.equal(r.text.length, 40_000);
  assert.equal(r.details.gekuerzt, true);
  assert.equal(dokumentFenster(doc, { project: "p", datei: "x.md" }).details.gekuerzt, false);
});

test("dokumentFenster: ungepagt mit Zeilennummern deckelt bei MAX_ZEILEN_UNGEPAGED Zeilen", () => {
  const mk = (text: string): Dokument => ({ text, datei: "x.md", parser: "md", verzeichnis: "A", frontmatter_zeilen: 0 });
  const text = Array.from({ length: MAX_ZEILEN_UNGEPAGED + 5 }, (_, i) => `Zeile ${i + 1}`).join("\n");
  const r = dokumentFenster(mk(text), { project: "p", datei: "x.md", mit_zeilennummern: true });
  assert.equal(r.details.zeilen_gesamt, MAX_ZEILEN_UNGEPAGED + 5);
  assert.equal(r.details.gekuerzt, true);
  assert.ok(r.text.endsWith(`L${MAX_ZEILEN_UNGEPAGED} | Zeile ${MAX_ZEILEN_UNGEPAGED}`));
  assert.match(r.kopf, /GEKÜRZT/);
});

test("dokumentFenster: Seitenpfad mit Zeilennummern — Nummern laufen dokumentweit durch", () => {
  const mk = (text: string): Dokument => ({ text, datei: "x.md", parser: "md", verzeichnis: "A", frontmatter_zeilen: 0 });
  const doc = leseDokument(BASE, { project: "Brandschutzschaum", datei: "2024_11004_AAB_EV.pdf" });
  assert.deepEqual(seitenMarkierungen(doc.text).map((m) => m.nr), [2]);
  const r = dokumentFenster(doc, { project: "p", datei: "x", seite_von: 2, seite_bis: 2, mit_zeilennummern: true });
  assert.ok(r.text.startsWith("L4 | <!-- page 2 -->\nL5 | Wiener Wohnen.\nL6 | 3. VERGABEVERFAHREN"), r.text);
  assert.throws(
    () => dokumentFenster(mk("x"), { project: "p", datei: "x", seite_von: 1 }),
    /keine Seitenmarker/
  );
});

test("dok_lesen (Tool, Fake-pi): ohne bidder liest es das A-Verzeichnis mit Zeilennummern", async () => {
  const cfg = ladeKonfig({ X_PI_OFS_BASE: BASE, X_PI_FAKT_URL: "http://fakt.test/write" }, "/gibt/es/nicht");
  const defs: any[] = [];
  kontextTools(cfg as any)({ registerTool: (d: any) => defs.push(d) } as any);
  const tool = defs.find((d) => d.name === "dok_lesen");
  assert.ok(tool);
  const r = await tool.execute("id", { project: "Brandschutzschaum", datei: "2024_11004_AAB_EV.pdf", zeile_von: 6, zeile_bis: 8, mit_zeilennummern: true });
  const text = r.content[0].text as string;
  assert.match(text, /📄 Zeile 6–8 von 8/);
  assert.ok(text.endsWith("L6 | 3. VERGABEVERFAHREN\nL7 | 3.3. Ausschreibungsunterlagen\nL8 | Beilage 01, Beilage 02."));
  assert.equal(r.details.verzeichnis, "A");
  assert.equal(r.details.parser, "pdfplumber");
});
