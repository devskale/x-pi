/** fn_ermitteln — deterministische FN-Auflösung (Härtung nach dem
 * Provenance-Halluzinations-Vorfall: Modell „wusste" FN, behauptete
 * 'aus audit_meta' — FN-Ermittlung gehört in Software, nicht ins LLM). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fnErmitteln, resolveFnViaSearch } from "../src/toolpacks/firmenbuch.js";

const BASE = path.join("/tmp", `xpi-fn-test-${Date.now()}`);

function bdir(bidder: string) {
  const d = path.join(BASE, "P", "B", bidder);
  mkdirSync(d, { recursive: true });
  return d;
}

test("job-FN gewinnt, valide Form erzwungen", () => {
  assert.deepEqual(fnErmitteln("P", "B", "123456x", BASE), { fn: "123456x", quelle: "job" });
  assert.match(JSON.stringify(fnErmitteln("P", "B", "12x34", BASE)), /unbelegt|hinweis/);
});

test("audit.meta.fn vor Sidecar", () => {
  const d = bdir("B1");
  writeFileSync(path.join(d, "audit.json"), JSON.stringify({ meta: { fn: "111111a" } }));
  writeFileSync(path.join(d, "Firmenbuchauszug.pdf.meta.json"), JSON.stringify({ details: { firmenbuchnummer: "222222b" } }));
  assert.equal(fnErmitteln("P", "B1", undefined, BASE).quelle, "audit_meta.fn");
});

test("Sidecar-Fundstelle in quelle dokumentiert", () => {
  const d = bdir("B2");
  writeFileSync(path.join(d, "audit.json"), JSON.stringify({ meta: {} }));
  writeFileSync(path.join(d, "2025-01-21 Firmenbuchauszug.pdf.meta.json"), JSON.stringify({ details: { firmenbuchnummer: "195777h" } }));
  const r = fnErmitteln("P", "B2", undefined, BASE);
  assert.equal(r.fn, "195777h");
  assert.equal(r.quelle, "sidecar:2025-01-21 Firmenbuchauszug.pdf");
});

test("Firmenbuch-Dateien vor anderen Sidecars (Doppel-Kandidat)", () => {
  const d = bdir("B3");
  writeFileSync(path.join(d, "audit.json"), JSON.stringify({}));
  writeFileSync(path.join(d, "A_GISA.pdf.meta.json"), JSON.stringify({ name: "FN 333333c Auszug" }));
  writeFileSync(path.join(d, "Firmenbuch X.pdf.meta.json"), JSON.stringify({ details: { firmenbuchnummer: "444444d" } }));
  const r = fnErmitteln("P", "B3", undefined, BASE);
  assert.equal(r.fn, "444444d");
  assert.match(r.quelle, /Firmenbuch/);
});

test("nichts gefunden → fn null + hinweis (nie raten)", () => {
  bdir("B4");
  const r = fnErmitteln("P", "B4", undefined, BASE);
  assert.equal(r.fn, null);
  assert.equal(r.quelle, "unbelegt");
  assert.ok(r.hinweis);
});

test("keine FN, aber Firmenname im audit.json → name-Fallback (User-Regel 2026-11-20)", () => {
  const d = bdir("B5");
  // Vorfall Traugott: meta.fn null, meta.firma.name gesetzt — Minimalanforderung
  writeFileSync(
    path.join(d, "audit.json"),
    JSON.stringify({ meta: { fn: null, bieter: "Georg Traugott GmbH", firma: { name: "Georg Traugott GmbH" } } }),
  );
  writeFileSync(path.join(d, "Beliebig.pdf.meta.json"), JSON.stringify({ text: "keine FN hier" }));
  const r = fnErmitteln("P", "B5", undefined, BASE);
  assert.equal(r.fn, null);
  assert.equal(r.name, "Georg Traugott GmbH");
  assert.equal(r.quelle, "audit_meta.firma.name");
  assert.match(r.hinweis ?? "", /firmenindex_suche/);
});

test("name-Fallback ohne firma.name: meta.bieter genügt", () => {
  const d = bdir("B6");
  writeFileSync(path.join(d, "audit.json"), JSON.stringify({ meta: { bieter: "KONSTANT Arbeitsschutz GmbH" } }));
  const r = fnErmitteln("P", "B6", undefined, BASE);
  assert.equal(r.name, "KONSTANT Arbeitsschutz GmbH");
});

test("resolveFnViaSearch: nur exakter Namensmatch, eindeutig", () => {
  // Realer Search-Slice (Georg Traugott): exakter Treffer vorn, fuzzy dahinter
  const results = [
    { fn: "195777h", name: "Georg Traugott GmbH" },
    { fn: "46911m", name: "Bergbahn Lofer GmbH" },
    { fn: "480212w", name: "Traugott Gastgewerbe GmbH in Liqu." },
  ];
  assert.equal(resolveFnViaSearch(results, "Georg Traugott GmbH"), "195777h");
  // Kein exakter Treffer ⇒ null (nie fuzzy raten)
  assert.equal(resolveFnViaSearch(results, "Traugott GmbH"), null);
  // Toleranz: Satzpunkt/Leerzeichen (Ordner ↔ Register)
  assert.equal(resolveFnViaSearch([{ fn: "111111a", name: "Muster GmbH m.b.H." }], "Muster GmbH m.b.H"), "111111a");
  // Uneindeutig (zwei exakte Treffer, verschiedene FN) ⇒ null
  assert.equal(
    resolveFnViaSearch(
      [
        { fn: "111111a", name: "Muster GmbH" },
        { fn: "222222b", name: "Muster GmbH" },
      ],
      "Muster GmbH",
    ),
    null,
  );
  assert.equal(resolveFnViaSearch(null, "X"), null);
  assert.equal(resolveFnViaSearch([], "X"), null);
});

test.after(() => rmSync(BASE, { recursive: true, force: true }));

// Validierungsfund 26.10.: meta.fn mit Leerzeichen ("FN 274413 z")
import { test } from "node:test";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { fnErmitteln } from "../src/toolpacks/firmenbuch.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("fn_ermitteln: FN 274413 z (Leerzeichen) wird normalisiert erkannt", () => {
  const base = mkdtempSync(join(tmpdir(), "fntest-"));
  const bDir = join(base, "P", "B", "X GmbH");
  mkdirSync(bDir, { recursive: true });
  writeFileSync(join(bDir, "audit.json"), JSON.stringify({ meta: { fn: "FN 274413 z" } }));
  const r = fnErmitteln("P", "X GmbH", undefined, base);
  assert.equal(r.fn, "274413z");
  rmSync(base, { recursive: true, force: true });
});

test("fn_ermitteln: klassische Form bleibt", () => {
  const base = mkdtempSync(join(tmpdir(), "fntest2-"));
  const bDir = join(base, "P", "B", "Y GmbH");
  mkdirSync(bDir, { recursive: true });
  writeFileSync(join(bDir, "audit.json"), JSON.stringify({ meta: { fn: "188942g" } }));
  const r = fnErmitteln("P", "Y GmbH", undefined, base);
  assert.equal(r.fn, "188942g");
  rmSync(base, { recursive: true, force: true });
});
