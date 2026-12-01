/** Mission dok_gliederung + Dokument-Leser + GliederungFinder — hermetisch (kein LLM, kein Netz):
 *  drei Dokumentwelten (nummerierte Vorlage, Überschriften, lose Aneinanderreihung) durch
 *  dasselbe Verfahren: Kandidaten → Markieren mit sofortiger Prüfung → Abschließen (Segmente + Baum). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { ladeKonfig } from "../src/konfig.js";
import { isMissionJob, ladeMissionen } from "../src/missionen/registry.js";
import { validiereBericht } from "../src/bericht.js";
import {
  MAX_ZEILEN_UNGEPAGED,
  type Dokument,
  dokumentFenster,
  leseDokument,
  safeSegment,
  seitenMarkierungen,
} from "../src/tools/dokument.js";
import {
  abschliessen,
  abschnittsText,
  istAbschnittsanfang,
  kandidaten,
  markieren,
  neuerStand,
  planen,
  untergliederung,
} from "../src/tools/gliederung.js";
import { gliederungTools } from "../src/tools/gliederungTools.js";
import { kontextTools } from "../src/tools/kontext.js";

// ── Bestand: eine Ausschreibung (nummeriert), ein LgU-Profil (Überschriften), ein Sammeldok (lose) ──

const BASE = mkdtempSync(path.join(os.tmpdir(), "xpi-gliederung-"));
mkdirSync(path.join(BASE, "Brandschutzschaum", "A", "md"), { recursive: true });
mkdirSync(path.join(BASE, "Ortlieb", "B", "Friedrich Ortlieb GmbH", "md"), { recursive: true });

const AAB = [
  "---", "extractor: pdfplumber", "parse_quality:", "  score: 5", "---",
  "Ausschreibungsunterlagen",
  "1. Ziel und Gegenstand dieses Vergabeverfahrens ................................... 4",
  "2. Auftraggeber ............................................................................... 4",
  "5. Eignung .................................................................................... 10",
  "5.3. Berufliche Zuverlässigkeit ............................................................ 12",
  "5.4. Technische Leistungsfähigkeit ...................................................... 14",
  "6. Angebote ................................................................................... 15",
  "",
  "1. ZIEL UND GEGENSTAND DIESES VERGABEVERFAHRENS",
  "Abschluss eines Rahmenvertrages.",
  "1. Dieser nummerierte Absatz ist kein Segmentanfang.",
  "2. AUFTRAGGEBER",
  "Wiener Wohnen.",
  "5. EIGNUNG",
  "5.1. Allgemeines",
  "Die Eignung ist nachzuweisen.",
  "5.3. Berufliche Zuverlässigkeit",
  "(3) Nachweis: Strafregister, nicht älter als drei Monate.",
  "5.7. Dieser Absatz ist keine Überschrift.",
  "5.4. TECHNISCHE LEISTUNGSFÄHIGKEIT",
  "5.4.1. Referenzprojekte",
  "Mindestens ein Referenzprojekt.",
  "6. ANGEBOTE",
  "6.7. Inhalt und Form des Angebotes",
  "6.8. Unterfertigung des Angebotes",
  "Das Angebot ist elektronisch zu unterfertigen.",
].join("\n");
writeFileSync(path.join(BASE, "Brandschutzschaum", "A", "md", "AAB.pdfplumber.md"), AAB);
writeFileSync(path.join(BASE, "Brandschutzschaum", "A", "AAB.pdf"), "%PDF");

const LGU = [
  "---", "extractor: docling", "---",
  "--- Seite 1 ---",
  "",
  "## Liste geeigneter Unternehmen - LgU ®",
  "## UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE",
  "## Inhaltsverzeichnis",
  "- Stammdaten",
  "## Stammdaten",
  "Firmenbuchnummer 123456x.",
  "## Befugnis",
  "GISA-Nachweis.",
  "### GISA",
  "Details.",
  "## Zuverlässigkeit",
  "Strafregister.",
].join("\n");
writeFileSync(path.join(BASE, "Ortlieb", "B", "Friedrich Ortlieb GmbH", "md", "Profil.docling.md"), LGU);

const SAMMEL = [
  "Firmenbuchauszug",
  "FN 195777h, Georg Traugott GmbH.",
  "",
  "--- Seite 2 ---",
  "",
  "Strafregisterbescheinigung",
  "Keine Eintragung.",
  "",
  "Sozialversicherungsbescheinigung",
  "Kein Rückstand.",
].join("\n");
writeFileSync(path.join(BASE, "Ortlieb", "B", "Friedrich Ortlieb GmbH", "GesamtPDF.md"), SAMMEL);

test.after(() => rmSync(BASE, { recursive: true, force: true }));

// ── Mission (Daten) ──────────────────────────────────────────────────────────

test("Mission dok_gliederung: geladen, drei Schritte, schreibt nicht, ohne bidder gültig", () => {
  const m = ladeMissionen("missionen").get("dok_gliederung");
  assert.ok(m, "dok_gliederung in Registry");
  assert.equal(m.schreiben.enabled, false);
  assert.match(m.systemPrompt, /dok_verzeichnis/);
  assert.match(m.systemPrompt, /dok_segment_markieren/);
  assert.match(m.systemPrompt, /dok_gliederung_abschliessen/);
  assert.match(m.systemPrompt, /lose Aneinanderreihung/i);
  assert.ok(!/aab_sektionen/i.test(m.systemPrompt), "kein AAB-Name — gültig für alle gegliederten Dokumente");
  assert.deepEqual(m.bericht.required, ["datei", "zeilen_gesamt", "sektionen", "quelle", "unsicherheiten"]);
  assert.deepEqual(m.werkzeuge, ["status", "kontext", "gliederung"], "Werkzeugoberfläche je Mission — nur was sie braucht");
  assert.deepEqual(m.toolpacks, []);
  const gf = ladeMissionen("missionen").get("gf_stand")!;
  assert.equal(gf.werkzeuge, null, "ohne Angabe: alle Kern-Werkzeuge (bisheriges Verhalten)");
  assert.equal(gf.toolpacks, null, "ohne Angabe: Toolpacks der Konfig");

  const jobA = { fakt: "dok_gliederung", project: "Brandschutzschaum", dokument: "AAB.pdf", model: "tu@qwen-3.8-27b" };
  assert.ok(isMissionJob(jobA));
  const upA = m.userPrompt(jobA);
  assert.match(upA, /A-Verzeichnis/, "ohne bidder: Hinweis A-Verzeichnis (nicht der Bieter-Text mit leerem Namen)");
  assert.ok(!/Bieter:/.test(upA));
  assert.match(upA, /Dokument: AAB\.pdf/);
  const upB = m.userPrompt({ fakt: "dok_gliederung", project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", dokument: "GesamtPDF.pdf" });
  assert.match(upB, /Bieter: Friedrich Ortlieb GmbH/);
  assert.match(m.userPrompt({ fakt: "dok_gliederung", project: "P" }), /Dokument: FEHLT/);
  assert.ok(!isMissionJob({ project: "p", fakt: "dok_gliederung", model: 42 }));
});

test("Bericht-Vertrag: vollständiger Bericht gültig, ohne sektionen abgelehnt", () => {
  const m = ladeMissionen("missionen").get("dok_gliederung")!;
  const gut = '```json\n{"datei":"AAB.pdfplumber.md","zeilen_gesamt":27,"sektionen":[{"nummer":"1","titel":"ZIEL","ebene":1,"zeile_start":11,"zeile_end":12,"zeichen":80,"kinder":[]}],"quelle":"dok_gliederung: x","unsicherheiten":[]}\n```';
  assert.equal(validiereBericht(gut, m).ok, true);
  assert.equal(validiereBericht('```json\n{"datei":"x","zeilen_gesamt":9,"quelle":"q","unsicherheiten":[]}\n```', m).ok, false);
});

// ── Dokument-Leser ───────────────────────────────────────────────────────────

test("leseDokument: A/ ohne bidder, B/ mit bidder, längster Zwilling, Frontmatter als Basis", () => {
  const aab = leseDokument(BASE, { project: "Brandschutzschaum", datei: "AAB.pdf" });
  assert.equal(aab.verzeichnis, "A");
  assert.equal(aab.parser, "pdfplumber");
  assert.equal(aab.frontmatter_zeilen, 5);
  assert.ok(aab.text.startsWith("Ausschreibungsunterlagen"));
  const lgu = leseDokument(BASE, { project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", datei: "GesamtPDF.md" });
  assert.equal(lgu.verzeichnis, "B");
  assert.equal(lgu.frontmatter_zeilen, 0);
  assert.equal(leseDokument(BASE, { project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", datei: "Profil.pdf" }).parser, "docling");
  assert.throws(() => leseDokument(BASE, { project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", datei: "gibt-es-nicht.pdf" }), /kein lesbarer/);
  assert.throws(() => leseDokument(BASE, { project: "../etc", datei: "x.pdf" }), /ungültiger Projektname/);
  assert.throws(() => leseDokument(BASE, { project: "Ortlieb", bidder: "../../etc", datei: "x.pdf" }), /ungültige Namen/);
  assert.equal(safeSegment("a/b"), null);
});

test("dokumentFenster: Zeilennummern 1-basiert, dokumentweit, mit Basis-Hinweis; Zeilenfenster; roher Text ohne Nummern", () => {
  const doc = leseDokument(BASE, { project: "Brandschutzschaum", datei: "AAB.pdf" });
  const alles = dokumentFenster(doc, { project: "p", datei: "x", mit_zeilennummern: true });
  assert.ok(alles.text.startsWith("L1 | Ausschreibungsunterlagen"));
  assert.ok(alles.text.includes("\nL9 | 1. ZIEL UND GEGENSTAND"));
  assert.equal(alles.details.zeilen_gesamt, 26);
  assert.equal(alles.details.frontmatter_zeilen, 5);
  assert.match(alles.kopf, /NACH dem Frontmatter \(5 Zeilen/);
  const fenster = dokumentFenster(doc, { project: "p", datei: "x", zeile_von: 11, zeile_bis: 12, mit_zeilennummern: true });
  assert.equal(fenster.text, "L11 | 1. Dieser nummerierte Absatz ist kein Segmentanfang.\nL12 | 2. AUFTRAGGEBER");
  assert.equal(dokumentFenster(doc, { project: "p", datei: "x", zeile_von: 13, zeile_bis: 13, mit_zeilennummern: false }).text, "Wiener Wohnen.");
  const roh = dokumentFenster({ ...doc, text: "x".repeat(45_000) }, { project: "p", datei: "x" });
  assert.equal(roh.kopf, "", "ungepagt ohne Nummern bleibt roher Text");
  assert.equal(roh.text.length, 40_000);
  assert.equal(roh.details.gekuerzt, true);
});

test("dokumentFenster: Zeilen-Deckel und Seitenmarker beider Parser (pdfplumber <!-- page -->, docling --- Seite ---)", () => {
  const mk = (text: string): Dokument => ({ text, datei: "x.md", parser: "md", verzeichnis: "A", frontmatter_zeilen: 0 });
  const lang = Array.from({ length: MAX_ZEILEN_UNGEPAGED + 5 }, (_, i) => `Zeile ${i + 1}`).join("\n");
  const r = dokumentFenster(mk(lang), { project: "p", datei: "x", mit_zeilennummern: true });
  assert.equal(r.details.gekuerzt, true);
  assert.ok(r.text.endsWith(`L${MAX_ZEILEN_UNGEPAGED} | Zeile ${MAX_ZEILEN_UNGEPAGED}`));
  const lgu = leseDokument(BASE, { project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", datei: "Profil.pdf" });
  assert.deepEqual(seitenMarkierungen(lgu.text).map((m) => m.nr), [1]);
  const seite = dokumentFenster(lgu, { project: "p", bidder: "b", datei: "x", seite_von: 1, seite_bis: 1, mit_zeilennummern: true });
  assert.ok(seite.text.startsWith("L1 | --- Seite 1 ---\nL2 | \nL3 | ## Liste"), seite.text);
  assert.throws(() => dokumentFenster(mk("x"), { project: "p", datei: "x", seite_von: 1 }), /keine Seitenmarker/);
});

// ── GliederungFinder (rein) ──────────────────────────────────────────────────

const stand = (text: string) => neuerStand({ datei: "x.md", parser: "md", verzeichnis: "A", text, frontmatter_zeilen: 0 });
const zeile = (s: ReturnType<typeof stand>, text: string): number => s.lines.findIndex((l) => l.includes(text)) + 1;
/** Zeile im TEXT (letzte Fundstelle — die erste ist oft der Verzeichniseintrag). */
const zeileText = (s: ReturnType<typeof stand>, text: string): number => s.lines.lastIndexOf(s.lines.filter((l) => l.includes(text)).at(-1) ?? "") + 1;

test("Kandidaten + Planen: nummeriertes Verzeichnis gewinnt, sonst Überschriften, sonst der Agent", () => {
  const aab = stand(AAB.replace(/^---\n[\s\S]*?\n---\n/, ""));
  const k = kandidaten(aab.lines);
  assert.deepEqual(k.verzeichnis.map((e) => e.nummer), ["1", "2", "5", "6"], "nur einstellige Einträge, eindeutig");
  assert.equal(planen(aab).quelle, "verzeichnis");
  assert.equal(aab.geplant?.anzahl, 4);

  const lgu = stand(LGU.replace(/^---\n[\s\S]*?\n---\n/, ""));
  const kl = kandidaten(lgu.lines);
  assert.ok(kl.ueberschriften.some((u) => u.titel === "Stammdaten" && u.ebene === 2));
  assert.equal(planen(lgu).quelle, "ueberschriften", "häufigste Ebene (##) = Hauptsegmente");
  assert.deepEqual(lgu.geplant?.titel, ["Liste geeigneter Unternehmen - LgU ®", "UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE", "Inhaltsverzeichnis", "Stammdaten", "Befugnis", "Zuverlässigkeit"], "alle ##-Überschriften — welchen davon Hauptsegmente sind, entscheidert der Agent (hier: Planen mit eigener Liste)");

  const sammel = stand(SAMMEL);
  assert.deepEqual(kandidaten(sammel.lines), { verzeichnis: [], verzeichnis_titel: [], ueberschriften: [] }, "lose Aneinanderreihung ohne Kandidaten");
  // LgU in der pdfplumber-Fassung: Verzeichnis mit Punktführern OHNE Nummern.
  const lguPlain = stand(["Inhaltsverzeichnis", "Stammdaten...... 2", "Befugnis...... 3", "Zuverlässigkeit...... 5", "", "Stammdaten", "FN 1", "Befugnis", "GISA"].join("\n"));
  const kp = kandidaten(lguPlain.lines);
  assert.deepEqual(kp.verzeichnis_titel, ["Stammdaten", "Befugnis", "Zuverlässigkeit"]);
  const gp = planen(lguPlain);
  assert.equal(gp.quelle, "verzeichnis");
  assert.equal(gp.nummern, null);
  assert.equal(markieren(lguPlain, { zeile_start: 5, titel: "Stammdaten" }).ok, true, "Titel aus dem nummernlosen Verzeichnis genügt");
  const geplant = planen(sammel, { anzahl: 3, titel: ["Firmenbuchauszug", "Strafregisterbescheinigung", "Sozialversicherungsbescheinigung"] });
  assert.equal(geplant.quelle, "agent");
  assert.equal(geplant.anzahl, 3);
});

test("istAbschnittsanfang: Nummer oder Titel (mit Toleranz für Marker)", () => {
  assert.equal(istAbschnittsanfang("5. EIGNUNG", "Eignung", "5"), true);
  assert.equal(istAbschnittsanfang("5.3. Berufliche Zuverlässigkeit", "Berufliche Zuverlässigkeit", null), true);
  assert.equal(istAbschnittsanfang("## Stammdaten", "Stammdaten", null), true);
  assert.equal(istAbschnittsanfang("Strafregisterbescheinigung", "Strafregisterbescheinigung", null), true);
  assert.equal(istAbschnittsanfang("(3) Nachweis: Strafregister", "Berufliche Zuverlässigkeit", null), false);
  assert.equal(istAbschnittsanfang("Wiener Wohnen.", "Auftraggeber", "2"), false);
  assert.equal(istAbschnittsanfang("5.30. Etwas anderes", "Eignung", "5.3"), false, "Nummer muss an der Grenze enden, Titel passt nicht");
});

test("Markieren (nummeriert): Folge, Zeile, Nummer — Kandidaten statt stiller Korrektur", () => {
  const s = stand(AAB.replace(/^---\n[\s\S]*?\n---\n/, ""));
  planen(s);
  const falscheNummer = markieren(s, { zeile_start: zeile(s, "2. AUFTRAGGEBER"), nummer_im_dokument: "2" });
  assert.equal(falscheNummer.ok, false);
  if (!falscheNummer.ok) assert.match(falscheNummer.fehler, /führt das Verzeichnis 1/);
  const ausserhalb = markieren(s, { zeile_start: 999, nummer_im_dokument: "1" });
  assert.equal(ausserhalb.ok, false);
  if (!ausserhalb.ok) assert.match(ausserhalb.fehler, /außerhalb/);
  const keinAnfang = markieren(s, { zeile_start: zeile(s, "Abschluss eines Rahmenvertrages"), nummer_im_dokument: "1", titel: "Ziel und Gegenstand" });
  assert.equal(keinAnfang.ok, false);
  if (!keinAnfang.ok) {
    assert.match(keinAnfang.fehler, /nicht der Anfang/);
    assert.ok(keinAnfang.kandidaten?.some((k) => k.zeile === zeile(s, "1. ZIEL")), "Kandidat nennt die richtige Zeile");
  }
  const ok = markieren(s, { zeile_start: zeile(s, "1. ZIEL"), nummer_im_dokument: "1", typ: "neutral" });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.nummer, "1");
    assert.equal(ok.erwartet_naechste, "2");
  }
  const zurueck = markieren(s, { zeile_start: zeile(s, "1. ZIEL") - 1, nummer_im_dokument: "2" });
  assert.equal(zurueck.ok, false);
  if (!zurueck.ok) assert.match(zurueck.fehler, /liegt nicht nach Abschnitt 1/);
  const absatz = markieren(s, { zeile_start: zeile(s, "1. Dieser nummerierte Absatz"), nummer_im_dokument: "2" });
  assert.equal(absatz.ok, false, "Absatz mit Satzzeichen ist kein Segmentanfang (Nummer 1 passt nicht zu 2)");
  assert.equal(markieren(s, { zeile_start: zeileText(s, "2. AUFTRAGGEBER"), nummer_im_dokument: "2" }).ok, true);
  assert.equal(markieren(s, { zeile_start: zeileText(s, "5. EIGNUNG"), nummer_im_dokument: "5" }).ok, true);
  assert.equal(markieren(s, { zeile_start: zeileText(s, "6. ANGEBOTE"), nummer_im_dokument: "6" }).ok, true);
  const zuviel = markieren(s, { zeile_start: 20, nummer_im_dokument: "7" });
  assert.equal(zuviel.ok, false);
  if (!zuviel.ok) assert.match(zuviel.fehler, /schon markiert/);
});

test("Markieren (lose Aneinanderreihung): Titel der Dokumentzeile genügt, Seitenmarker davor toleriert", () => {
  const s = stand(SAMMEL);
  planen(s, { anzahl: 3, titel: ["Firmenbuchauszug", "Strafregisterbescheinigung", "Sozialversicherungsbescheinigung"] });
  assert.equal(markieren(s, { zeile_start: 1, titel: "Firmenbuchauszug" }).ok, true);
  const falscheReihenfolge = markieren(s, { zeile_start: zeile(s, "Sozialversicherungsbescheinigung"), titel: "Sozialversicherungsbescheinigung" });
  assert.equal(falscheReihenfolge.ok, false);
  if (!falscheReihenfolge.ok) assert.match(falscheReihenfolge.fehler, /an dieser Stelle ist Segment 2 „Strafregisterbescheinigung“/);
  // Marker-Zeile „--- Seite 2 ---“ als Anfang: Titel steht zwei Zeilen danach → toleriert.
  const ok = markieren(s, { zeile_start: 4, titel: "Strafregisterbescheinigung" });
  assert.equal(ok.ok, true);
  assert.equal(markieren(s, { zeile_start: zeile(s, "Sozialversicherungsbescheinigung"), titel: "Sozialversicherungsbescheinigung", typ: "urkunde" }).ok, true);
  assert.deepEqual(s.markiert.map((m) => `${m.nummer}:${m.titel}:${m.typ}`), ["1:Firmenbuchauszug:neutral", "2:Strafregisterbescheinigung:neutral", "3:Sozialversicherungsbescheinigung:urkunde"]);
});

test("Abschließen: Segmente Start/Ende, Baum (nummerierte Kinder und Markdown-Kinder), Lücken gemeldet", () => {
  const s = stand(AAB.replace(/^---\n[\s\S]*?\n---\n/, ""));
  planen(s);
  for (const [text, nr] of [["1. ZIEL UND", "1"], ["2. AUFTRAGGEBER", "2"], ["5. EIGNUNG", "5"], ["6. ANGEBOTE", "6"]] as const) {
    assert.equal(markieren(s, { zeile_start: zeileText(s, text), nummer_im_dokument: nr }).ok, true, text);
  }
  const bericht = abschliessen(s);
  assert.equal(bericht.zeilen_gesamt, 26);
  assert.deepEqual(bericht.unsicherheiten, []);
  assert.equal(bericht.zeilen_gesamt, 26);
  assert.deepEqual(bericht.sektionen.map((k) => `${k.nummer}:${k.zeile_start}-${k.zeile_end}`), [
    `1:${zeile(s, "1. ZIEL")}-${zeile(s, "2. AUFTRAGGEBER") - 1}`,
    `2:${zeile(s, "2. AUFTRAGGEBER")}-${zeile(s, "5. EIGNUNG") - 1}`,
    `5:${zeile(s, "5. EIGNUNG")}-${zeile(s, "6. ANGEBOTE") - 1}`,
    `6:${zeile(s, "6. ANGEBOTE")}-26`,
  ]);
  const eignung = bericht.sektionen[2]!;
  assert.deepEqual(eignung.kinder.map((k) => `${k.nummer}:${k.titel}:${k.zeile_start}-${k.zeile_end}:kinder=${k.kinder.length}`), [
    `5.1:Allgemeines:${zeileText(s, "5.1. Allgemeines")}-${zeileText(s, "5.3. Berufliche") - 1}:kinder=0`,
    `5.3:Berufliche Zuverlässigkeit:${zeileText(s, "5.3. Berufliche")}-${zeileText(s, "5.4. TECHNISCHE") - 1}:kinder=0`,
    `5.4:TECHNISCHE LEISTUNGSFÄHIGKEIT:${zeileText(s, "5.4. TECHNISCHE")}-${zeileText(s, "5.4.1.") - 1}:kinder=1`,
  ], "5.7-Absatz fällt heraus, 5.4.1 hängt unter 5.4 (Blatt bis zur nächsten Überschrift)");
  assert.deepEqual(eignung.kinder[2]!.kinder.map((k) => `${k.nummer}:${k.ebene}`), ["5.4.1:3"]);
  assert.deepEqual(bericht.sektionen[3]!.kinder.map((k) => k.nummer), ["6.7", "6.8"], "erstes Kind 6.7 direkt hinter der Überschrift wird akzeptiert");

  const lgu = stand(LGU.replace(/^---\n[\s\S]*?\n---\n/, ""));
  planen(lgu);
  planen(lgu, { anzahl: 4, titel: ["UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE", "Stammdaten", "Befugnis", "Zuverlässigkeit"] });
  for (const titel of lgu.geplant!.titel) {
    const z = lgu.lines.findIndex((l) => l.trim() === `## ${titel}`) + 1;
    assert.equal(markieren(lgu, { zeile_start: z, titel }).ok, true, titel);
  }
  const lguBericht = abschliessen(lgu);
  const befugnis = lguBericht.sektionen.find((k) => k.titel === "Befugnis")!;
  assert.deepEqual(befugnis.kinder.map((k) => `${k.titel}:${k.ebene}`), ["GISA:2"], "### unter ##");
  assert.equal(lguBericht.sektionen.at(-1)!.zeile_end, lgu.lines.length);

  const luecke = stand(SAMMEL);
  planen(luecke, { anzahl: 3, titel: ["Firmenbuchauszug", "Strafregisterbescheinigung", "Sozialversicherungsbescheinigung"] });
  markieren(luecke, { zeile_start: 1, titel: "Firmenbuchauszug" });
  const lueckeBericht = abschliessen(luecke);
  assert.equal(lueckeBericht.sektionen.length, 1);
  assert.equal(lueckeBericht.sektionen[0]!.zeile_end, 10, "einzelnes Segment reicht bis zum Dokumentende");
  assert.match(lueckeBericht.unsicherheiten[0]!, /nur 1 von 3 .* fehlt: 2\. Strafregisterbescheinigung; 3\. Sozialversicherungsbescheinigung/);
  assert.equal(abschnittsText(luecke, "1")?.startsWith("Firmenbuchauszug\nFN 195777h"), true);
  assert.equal(abschnittsText(luecke, "9"), null);
  assert.equal(abschnittsText(s, "5", true)?.split("\n")[0], `L${zeile(s, "5. EIGNUNG")} | 5. EIGNUNG`);
});

test("untergliederung: reine Funktion für einen Bereich", () => {
  const lines = ["5. Eignung", "5.1. A", "x", "5.2. B", "5.2.1. C", "y", "5.9. Absatz.", "6. Angebote"];
  const wurzel = { nummer: "1", nummer_im_dokument: "5", titel: "Eignung", zeile_start: 1, typ: "neutral", zeile_text: "5. Eignung" };
  const baum = untergliederung(lines, 1, 7, wurzel);
  assert.deepEqual(baum.map((k) => `${k.nummer}:${k.zeile_start}-${k.zeile_end}:${k.kinder.map((c) => c.nummer)}`), ["5.1:2-3:", "5.2:4-4:5.2.1"], "Blatt-Bereiche bis zur nächsten Überschrift; 5.9-Absatz (Satzzeichen) fällt heraus");
});

// ── Werkzeuge über Fake-pi ───────────────────────────────────────────────────

function fange(factory: (pi: any) => void): any[] {
  const defs: any[] = [];
  factory({ registerTool: (d: any) => defs.push(d) });
  return defs;
}
const execTool = async (defs: any[], name: string, params: any): Promise<any> =>
  JSON.parse((await defs.find((d) => d.name === name)!.execute("id", params)).content[0].text);

test("Werkzeuge: Verzeichnis → Planen → Markieren (mit Korrektur) → Abschließen → Segment-Text", async () => {
  const cfg = ladeKonfig({ X_PI_OFS_BASE: BASE, X_PI_FAKT_URL: "http://fakt.test/write" }, "/gibt/es/nicht");
  const defs = fange(gliederungTools(cfg as any));
  const tools = defs.map((d) => d.name);
  assert.deepEqual(tools, ["dok_verzeichnis", "dok_gliederung_planen", "dok_segment_markieren", "dok_gliederung_abschliessen", "dok_segment_text"]);

  const aab = { project: "Brandschutzschaum", datei: "AAB.pdf" };
  const v = await execTool(defs, "dok_verzeichnis", aab);
  assert.equal(v.zeilen_gesamt, 26);
  assert.equal(v.geplant.anzahl, 4);
  assert.equal(v.geplant.quelle, "verzeichnis");
  assert.match(v.hinweis, /steht fest/);

  const ziele = v.ueberschriften.length === 0 ? null : null; // nummerierte Vorlage: keine Markdown-Überschriften nötig
  void ziele;
  const textLines = leseDokument(BASE, aab).text.split("\n");
  const L = (text: string) => textLines.findIndex((l) => l.includes(text)) + 1;
  const falsch = await execTool(defs, "dok_segment_markieren", { ...aab, zeile_start: L("Abschluss eines Rahmenvertrages"), nummer_im_dokument: "1", titel: "Ziel und Gegenstand dieses Vergabeverfahrens" });
  assert.equal(falsch.ok, false);
  assert.ok(falsch.kandidaten.some((k: any) => k.zeile === L("1. ZIEL")));
  for (const [text, nummer_im_dokument] of [["1. ZIEL", "1"], ["2. AUFTRAGGEBER", "2"], ["5. EIGNUNG", "5"], ["6. ANGEBOTE", "6"]] as const) {
    const r = await execTool(defs, "dok_segment_markieren", { ...aab, zeile_start: L(text), nummer_im_dokument });
    assert.equal(r.ok, true, `${nummer_im_dokument} @${text}`);
  }
  const bericht = await execTool(defs, "dok_gliederung_abschliessen", aab);
  assert.deepEqual(bericht.sektionen.map((k: any) => `${k.nummer}:${k.zeile_start}-${k.zeile_end}`), [
    `1:${L("1. ZIEL")}-${L("2. AUFTRAGGEBER") - 1}`,
    `2:${L("2. AUFTRAGGEBER")}-${L("5. EIGNUNG") - 1}`,
    `5:${L("5. EIGNUNG")}-${L("6. ANGEBOTE") - 1}`,
    `6:${L("6. ANGEBOTE")}-26`,
  ]);
  assert.match(bericht.quelle, /4 Hauptabschnitte markiert \(verzeichnis\)/);
  const text = await execTool(defs, "dok_segment_text", { ...aab, nummer: "5", mit_zeilennummern: true, max_zeichen: 30 });
  assert.equal(text.gekuerzt, true);
  assert.ok(text.text.startsWith(`L${L("5. EIGNUNG")} | 5. EIGNUNG`));
  assert.equal((await execTool(defs, "dok_segment_text", { ...aab, nummer: "9" })).ok, false);

  // LgU (B-Verzeichnis): Überschriften-Kandidaten → Planen aus der häufigsten Ebene.
  const lgu = { project: "Ortlieb", bidder: "Friedrich Ortlieb GmbH", datei: "Profil.pdf" };
  const lv = await execTool(defs, "dok_verzeichnis", lgu);
  assert.equal(lv.geplant, null);
  assert.ok(lv.ueberschriften.some((u: any) => u.titel === "Stammdaten"));
  const plan = await execTool(defs, "dok_gliederung_planen", { ...lgu, anzahl: 4, titel: ["UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE", "Stammdaten", "Befugnis", "Zuverlässigkeit"] });
  assert.equal(plan.geplant.quelle, "agent");
  const stammdaten = lv.ueberschriften.find((u: any) => u.titel === "Stammdaten").zeile;
  assert.equal((await execTool(defs, "dok_segment_markieren", { ...lgu, zeile_start: stammdaten, titel: "Stammdaten" })).ok, false, "Reihenfolge: Segment 1 fehlt noch");
  assert.equal((await execTool(defs, "dok_segment_markieren", { ...lgu, zeile_start: lv.ueberschriften.find((u: any) => u.titel === "UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE").zeile, titel: "UNTERNEHMENSPROFIL - EIGNUNGSNACHWEISE" })).ok, true);

  // dok_lesen (Kontext) bleibt für das Lesen mit Zeilennummern zuständig.
  const kt = fange((pi: any) => kontextTools(cfg as any)(pi));
  const z5 = L("5. EIGNUNG");
  const r = await kt.find((d) => d.name === "dok_lesen")!.execute("id", { ...aab, zeile_von: z5, zeile_bis: z5 + 1, mit_zeilennummern: true });
  assert.ok(r.content[0].text.endsWith(`L${z5} | 5. EIGNUNG\nL${z5 + 1} | 5.1. Allgemeines`));
});

test("Werkzeug-Schemata sind Gemini-kompatibel: kein `const`/`anyOf` (FunctionDeclaration-Validierung lehnt sie ab)", async () => {
  const { statusTool } = await import("../src/tools/status.js");
  const { schreibenTool } = await import("../src/tools/schreiben.js");
  const cfg = ladeKonfig({ X_PI_OFS_BASE: BASE, X_PI_FAKT_URL: "http://fakt.test/write" }, "/gibt/es/nicht");
  const defs = [
    ...fange((pi: any) => statusTool(pi)),
    ...fange((pi: any) => kontextTools(cfg as any)(pi)),
    ...fange((pi: any) => gliederungTools(cfg as any)(pi)),
    ...fange((pi: any) => schreibenTool(cfg as any, "0.0.0-test")(pi)),
  ];
  assert.ok(defs.length >= 10);
  for (const def of defs) {
    const schema = JSON.stringify(def.parameters);
    assert.ok(!/"const"/.test(schema), `${def.name}: const im Schema`);
    assert.ok(!/"anyOf"/.test(schema), `${def.name}: anyOf im Schema`);
  }
});
