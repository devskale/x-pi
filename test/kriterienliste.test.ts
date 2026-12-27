/** Kriterienliste: weiter nur ohne offene Zeilen, IDs vom Werkzeug, Seiten aus den Zeilen, alles oder nichts. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ladeKonfig } from "../src/konfig.js";
import { kriterienToolpack } from "../src/toolpacks/kriterien.js";
import { fakePi } from "./harness.js";
import { aendern, ergebnis, lies, neuerStand, offeneZeilen, schneide, zeilenListe, type KriteriumEingabe } from "../src/tools/kriterienliste.js";

const TEXT = ["--- Seite 1 ---", "# Eignung", "Regel A", "Regel B", "--- Seite 2 ---", "# Form", "Regel C", "", "Regel D"].join("\n");
const k = (name: string, zeilen: string, mehr: Partial<KriteriumEingabe> = {}): KriteriumEingabe => ({ name, typ: "Eignung", kategorie: "BERUFL", anforderung: name, dokumente: ["Auszug"], zeilen, ...mehr });

test("schneidet lückenlos und vor einer Überschrift", () => {
  const z = TEXT.split("\n");
  const teile = schneide(z, 60);
  assert.equal(teile[0]!.von, 1);
  assert.equal(teile.at(-1)!.bis, z.length);
  teile.slice(1).forEach((t, i) => assert.equal(t.von, teile[i]!.bis + 1));
  assert.equal(z[teile[1]!.von - 1], "# Form");
  assert.ok(schneide(["x".repeat(500), "y"], 10).length === 2, "eine überlange Zeile hält nicht auf");
});

test("der nächste Abschnitt kommt erst, wenn jede Zeile untergebracht ist", () => {
  const s = neuerStand(TEXT, 60);
  assert.throws(() => aendern(s, {}), /erst Abschnitt 1/);
  lies(s, 1);
  assert.deepEqual(offeneZeilen(s), [3, 4]);
  assert.deepEqual(aendern(s, { neu: [k("A", "3")] }), { angelegt: ["E_BERUFL_001 A"], offen: [4] });
  assert.throws(() => lies(s, 2), /L4 \| Regel B/);
  assert.throws(() => ergebnis(s), /noch nicht gelesen/);
  aendern(s, { weggelassen: [{ zeilen: "4", grund: "Ablauf des Auftraggebers" }] });
  assert.match(lies(s, 2).text, /L7 \| Regel C/);
  aendern(s, { neu: [k("C", "7", { typ: "Formal", kategorie: "DOK" })], erweitern: [{ id: "E_BERUFL_001", zeilen: "9", anforderung: "A und D" }] });
  const e = ergebnis(s);
  assert.deepEqual(e.kriterien.map((x) => [x.id, x.seiten]), [["E_BERUFL_001", [1, 2]], ["F_DOK_001", [2]]]);
  assert.equal(e.kriterien[0]!.anforderung, "A und D");
  assert.equal(e.weggelassen[0]!.text, "Regel B");
});

test("ein Fehler verwirft alle Änderungen des Aufrufs; Zusammenlegen verlangt den neuen Text", () => {
  const s = neuerStand(TEXT, 1000);
  lies(s, 1);
  assert.throws(() => aendern(s, { neu: [k("A", "3"), k("B", "99")] }), /nicht lesbar/);
  assert.equal(s.kriterien.length, 0);
  assert.throws(() => aendern(s, { neu: [k("A", "3", { dokumente: [] })] }), /dokumente ist leer/);
  aendern(s, { neu: [k("A", "3"), k("B", "4")] });
  assert.throws(() => aendern(s, { zusammenlegen: [{ id: "E_BERUFL_002", in: "E_BERUFL_001" }] }), /vollständige anforderung/);
  aendern(s, { zusammenlegen: [{ id: "E_BERUFL_002", in: "E_BERUFL_001" }], erweitern: [{ id: "E_BERUFL_001", zeilen: "3", anforderung: "A und B" }] });
  assert.deepEqual(s.kriterien.map((x) => [x.id, x.zeilen]), [["E_BERUFL_001", [3, 4]]]);
  assert.deepEqual(zeilenListe("L3-4, 7", 9), [3, 4, 7]);
});

test("ein abgebrochener Lauf setzt am gesicherten Stand fort, das Ergebnis steht in der Datei", async () => {
  const basis = mkdtempSync(path.join(tmpdir(), "x-pi-"));
  const stand = path.join(basis, "stand.json");
  mkdirSync(path.join(basis, "Projekt", "A"), { recursive: true });
  writeFileSync(path.join(basis, "Projekt", "A", "aab.md"), TEXT);
  const cfg = ladeKonfig({ X_PI_OFS_BASE: basis, X_PI_KRITERIEN_STAND: stand }, basis);
  const lauf = () => {
    const defs = kriterienToolpack(cfg).flatMap(fakePi);
    return async (name: string, params: unknown): Promise<string> =>
      ((await defs.find((d) => d.name === name)!.execute("t", params as never, undefined, undefined, {} as never)) as any).content[0].text;
  };
  const lies1 = { project: "Projekt", datei: "aab.md", abschnitt: 1 };
  const erster = lauf();
  await erster("ausschreibung_lesen", lies1);
  await erster("kriterien_aendern", { neu: [k("A", "3")], weggelassen: [{ zeilen: "4", grund: "Ablauf" }] });
  const zweiter = lauf();
  assert.match(await zweiter("ausschreibung_lesen", lies1), /E_BERUFL_001 A/);
  await zweiter("kriterien_aendern", { erweitern: [{ id: "E_BERUFL_001", zeilen: "7, 9" }] });
  assert.match(await zweiter("kriterien_abschliessen", { durchgesehen: true }), /^KRITERIEN/, "erst die Durchsicht");
  assert.match(await zweiter("kriterien_abschliessen", { durchgesehen: true }), /Abgeschlossen/);
  assert.deepEqual(JSON.parse(readFileSync(stand, "utf8")).ergebnis.kriterien[0].seiten, [1, 2]);
});
