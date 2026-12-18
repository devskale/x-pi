/** Schleifensperre: derselbe Werkzeugaufruf läuft höchstens `erlaubt`-mal, geänderte Parameter sind ein neuer Aufruf. */

import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { test } from "node:test";

import { aufrufSchluessel, mitSchleifensperre } from "../src/wiederholung.js";
import { ladeKonfig } from "../src/konfig.js";

function lauf(erlaubt: number, namen: string[]) {
  const gelaufen: string[] = [];
  const sperren: [string, number][] = [];
  const defs: any[] = [];
  const fabriken = namen.map((name) => (pi: any) => pi.registerTool({ name, execute: async (_id: string, p: unknown) => {
    gelaufen.push(aufrufSchluessel(name, p));
    return { content: [{ type: "text", text: "ok" }], details: {} };
  } }));
  for (const f of mitSchleifensperre(fabriken, { erlaubt, beiSperre: (w, n) => sperren.push([w, n]) })) f({ registerTool: (d: any) => defs.push(d) } as any);
  const rufe = (name: string, p: unknown) => defs.find((d) => d.name === name).execute("id", p);
  return { gelaufen, sperren, rufe };
}

test("derselbe Aufruf wird nach `erlaubt` Läufen gesperrt, mit Hinweis statt Ergebnis", async () => {
  const erlaubt = randomInt(1, 4), name = randomUUID(), p = { frage: randomUUID(), n: randomInt(100) };
  const l = lauf(erlaubt, [name]);
  const antworten = [];
  for (let i = 0; i < erlaubt + 2; i++) antworten.push((await l.rufe(name, p)).content[0].text);
  assert.equal(l.gelaufen.length, erlaubt);
  assert.deepEqual(l.sperren, [[name, 1], [name, 2]]);
  assert.match(antworten.at(-1)!, /Gesperrt/);
});

test("geänderte Parameter, andere Werkzeuge und andere Schlüsselreihenfolge", async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const l = lauf(1, [a, b]);
  await l.rufe(a, { x: 1, y: 2 });
  await l.rufe(a, { x: 1, y: 3 }); // umformuliert: läuft
  await l.rufe(b, { x: 1, y: 2 }); // anderes Werkzeug: läuft
  await l.rufe(a, { y: 2, x: 1 }); // dieselben Parameter, andere Reihenfolge: gesperrt
  assert.equal(l.gelaufen.length, 3);
  assert.deepEqual(l.sperren.map(([w]) => w), [a]);
});

test("die Grenze kommt aus der Konfiguration", () => {
  assert.ok(ladeKonfig({}, "/gibt/es/nicht").lauf.gleicheAufrufe > 0);
});
