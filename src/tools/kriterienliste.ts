/** Kriterienliste einer Ausschreibung, abschnittsweise aufgebaut — rein (kein pi, kein Netz).
 *
 * Das Modell liest Abschnitt für Abschnitt und ordnet jede Regelung einem neuen oder bestehenden Kriterium zu.
 * Vollständigkeit prüft das Werkzeug an den ZEILEN des Dokuments: Weiter geht es erst, wenn jede Textzeile des
 * Abschnitts zu einem Kriterium gehört oder mit Grund weggelassen ist. Das gilt für jede Form von Ausschreibung,
 * ohne Annahmen über Nummerierung oder Wortwahl; die Seiten eines Kriteriums folgen aus seinen Zeilen. */

import { seitenMarkierungen } from "./dokument.js";

export type KriteriumEingabe = {
  name: string;
  typ: "Formal" | "Eignung" | "Zuschlag";
  kategorie: string;
  anforderung: string;
  dokumente: string[];
  zeilen: string;
  [feld: string]: unknown;
};
export type Kriterium = { id: string; name: string; typ: string; kategorie: string; anforderung: string; dokumente: string[]; quelle?: string; zeilen: number[] };
export type Aenderung = {
  neu?: KriteriumEingabe[];
  erweitern?: Array<{ id: string; zeilen: string; [feld: string]: unknown }>;
  zusammenlegen?: Array<{ id: string; in: string }>;
  weggelassen?: Array<{ zeilen: string; grund: string }>;
};
export type Bereich = { von: number; bis: number };
export type Stand = {
  zeilen: string[];
  abschnitte: Bereich[];
  /** Index des zuletzt ausgegebenen Abschnitts, -1 vor dem ersten. */
  offen: number;
  kriterien: Kriterium[];
  weggelassen: Array<{ zeilen: number[]; grund: string }>;
};

const UEBERSCHRIFT = /^#{1,6}\s/;
/** Zeilen ohne Regelungsinhalt: leer, Überschrift, Seitenmarke und Fuß-/Kopfzeilenblock von pdf2md. */
const OHNE_INHALT = /^\s*$|^#{1,6}\s|^--- Seite \d+ ---|^<!-- page \d+ -->|^\*\*\[(Fuß|Kopf)zeile Seite \d+\]\*\*/;
const PRAEFIX = { Formal: "F", Eignung: "E", Zuschlag: "Z" } as const;

/** Text in Abschnitte von höchstens `maxZeichen` schneiden, am liebsten vor einer Überschrift, sonst an einer Leerzeile. */
export function schneide(zeilen: string[], maxZeichen: number): Bereich[] {
  const out: Bereich[] = [];
  let von = 0;
  while (von < zeilen.length) {
    let bis = von;
    for (let laenge = 0; bis < zeilen.length && (laenge += zeilen[bis]!.length + 1) <= maxZeichen; ) bis++;
    bis = Math.max(bis, von + 1);
    if (bis < zeilen.length) {
      const letzte = (passt: (z: string) => boolean) => {
        for (let i = bis; i > von + (bis - von) / 2; i--) if (passt(zeilen[i]!)) return i;
        return -1;
      };
      const schnitt = letzte((z) => UEBERSCHRIFT.test(z));
      const leer = schnitt === -1 ? letzte((z) => !z.trim()) : schnitt;
      if (leer !== -1) bis = leer;
    }
    out.push({ von: von + 1, bis });
    von = bis;
  }
  return out;
}

export function neuerStand(text: string, maxZeichen: number): Stand {
  const zeilen = text.split("\n");
  return { zeilen, abschnitte: schneide(zeilen, maxZeichen), offen: -1, kriterien: [], weggelassen: [] };
}

/** „12-15, 18“ → [12, 13, 14, 15, 18]; wirft bei allem anderen. */
export function zeilenListe(angabe: string, gesamt: number): number[] {
  const out = new Set<number>();
  for (const teil of String(angabe).split(",")) {
    const [a, b = a, ...rest] = teil.split("-").map((x) => Number(x.trim().replace(/^L/, "")));
    if (rest.length || !Number.isInteger(a) || !Number.isInteger(b) || a! < 1 || b! > gesamt || a! > b!)
      throw new Error(`zeilen „${angabe}“ nicht lesbar — erwartet z. B. "12-15, 18" (1 bis ${gesamt})`);
    for (let n = a!; n <= b!; n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

const bereiche = (nummern: number[]): Bereich[] => {
  const out: Bereich[] = [];
  for (const n of nummern) {
    const letzter = out[out.length - 1];
    if (letzter && n === letzter.bis + 1) letzter.bis = n;
    else out.push({ von: n, bis: n });
  }
  return out;
};

/** Textzeilen des Abschnitts, die weder zugeordnet noch weggelassen sind. */
export function offeneZeilen(stand: Stand, abschnitt = stand.offen): number[] {
  const b = stand.abschnitte[abschnitt];
  if (!b) return [];
  const belegt = new Set([...stand.kriterien, ...stand.weggelassen].flatMap((x) => x.zeilen));
  const out: number[] = [];
  for (let n = b.von; n <= b.bis; n++) if (!belegt.has(n) && !OHNE_INHALT.test(stand.zeilen[n - 1]!)) out.push(n);
  return out;
}

export const zeigeZeilen = (stand: Stand, nummern: number[]): string =>
  nummern.map((n) => `L${n} | ${stand.zeilen[n - 1]}`).join("\n");

export const register = (stand: Stand): string[] => stand.kriterien.map((k) => `${k.id} ${k.name}`);

/** Nächsten Abschnitt ausgeben. Solange im laufenden Zeilen offen sind, kommt kein neuer. */
export function lies(stand: Stand, abschnitt: number): { text: string; abschnitt: number; von: number } {
  const i = abschnitt - 1;
  if (!stand.abschnitte[i]) throw new Error(`Abschnitt ${abschnitt} gibt es nicht (1 bis ${stand.abschnitte.length})`);
  if (i > stand.offen + 1) throw new Error(`der Reihe nach: als Nächstes Abschnitt ${stand.offen + 2}`);
  if (i > stand.offen) {
    const offen = offeneZeilen(stand);
    if (offen.length)
      throw new Error(`Abschnitt ${stand.offen + 1} ist nicht fertig, diese Zeilen sind weder zugeordnet noch weggelassen:\n${zeigeZeilen(stand, offen)}`);
    stand.offen = i;
  }
  const b = stand.abschnitte[i]!;
  const nummern = Array.from({ length: b.bis - b.von + 1 }, (_, n) => b.von + n);
  return { abschnitt, von: stand.abschnitte.length, text: zeigeZeilen(stand, nummern.filter((n) => stand.zeilen[n - 1]!.trim())) };
}

/** Alle Änderungen auf einmal: Stimmt eine nicht, gilt keine — sonst wüsste das Modell nicht, was schon steht. */
export function aendern(stand: Stand, a: Aenderung): { angelegt: string[]; offen: number[] } {
  const gesamt = stand.abschnitte[stand.offen]?.bis;
  if (!gesamt) throw new Error("erst Abschnitt 1 lesen");
  const kriterien = structuredClone(stand.kriterien);
  const weggelassen = structuredClone(stand.weggelassen);
  const angelegt: string[] = [];
  const finde = (id: string): Kriterium => {
    const k = kriterien.find((x) => x.id === id);
    if (!k) throw new Error(`${id} gibt es nicht. Vorhanden: ${register(stand).join("; ") || "noch keines"}`);
    return k;
  };
  const vereint = (x: number[], y: number[]) => [...new Set([...x, ...y])].sort((p, q) => p - q);
  for (const { zeilen, ...k } of a.neu ?? []) {
    const praefix = PRAEFIX[k.typ];
    if (!praefix) throw new Error(`typ „${k.typ}“: Formal, Eignung oder Zuschlag`);
    if (!/^[A-Z]+$/.test(k.kategorie)) throw new Error(`kategorie „${k.kategorie}“: ein Kürzel aus der Liste`);
    for (const feld of ["name", "anforderung"] as const) if (!k[feld]?.trim()) throw new Error(`${feld} fehlt bei „${k.name}“`);
    if (!k.dokumente?.length) throw new Error(`dokumente ist leer bei „${k.name}“`);
    const stamm = `${praefix}_${k.kategorie}_`;
    const letzte = Math.max(0, ...[...stand.kriterien, ...kriterien].filter((x) => x.id.startsWith(stamm)).map((x) => Number(x.id.slice(stamm.length))));
    const id = stamm + String(letzte + 1).padStart(3, "0");
    kriterien.push({ ...k, id, zeilen: zeilenListe(zeilen, gesamt) } as Kriterium);
    angelegt.push(`${id} ${k.name}`);
  }
  for (const { id, zeilen, ...felder } of a.erweitern ?? []) {
    const k = finde(id);
    Object.assign(k, felder, { zeilen: vereint(k.zeilen, zeilenListe(zeilen, gesamt)) });
  }
  for (const { id, in: ziel } of a.zusammenlegen ?? []) {
    const weg = finde(id);
    const k = finde(ziel);
    if (weg === k) throw new Error(`${id} kann nicht in sich selbst aufgehen`);
    if (!a.erweitern?.some((e) => e.id === ziel && e.anforderung))
      throw new Error(`${ziel} nimmt ${id} auf: gib im selben Aufruf unter erweitern die vollständige anforderung von ${ziel} an`);
    k.zeilen = vereint(k.zeilen, weg.zeilen);
    kriterien.splice(kriterien.indexOf(weg), 1);
  }
  for (const w of a.weggelassen ?? []) {
    if (!w.grund?.trim()) throw new Error(`grund fehlt bei zeilen ${w.zeilen}`);
    weggelassen.push({ zeilen: zeilenListe(w.zeilen, gesamt), grund: w.grund });
  }
  stand.kriterien = kriterien;
  stand.weggelassen = weggelassen;
  return { angelegt, offen: offeneZeilen(stand) };
}

/** Ergebnis: jedes Kriterium mit seinen Zeilenbereichen und den Seiten, auf denen sie stehen. */
export function ergebnis(stand: Stand) {
  if (stand.offen < stand.abschnitte.length - 1) throw new Error(`noch nicht gelesen: Abschnitt ${stand.offen + 2} bis ${stand.abschnitte.length}`);
  const offen = offeneZeilen(stand);
  if (offen.length) throw new Error(`noch offen:\n${zeigeZeilen(stand, offen)}`);
  const text = stand.zeilen.join("\n");
  const marken = seitenMarkierungen(text).map((m) => ({ nr: m.nr, zeile: text.slice(0, m.idx).split("\n").length }));
  const seite = (n: number) => marken.filter((m) => m.zeile <= n).at(-1)?.nr;
  return {
    kriterien: stand.kriterien.map(({ zeilen, ...k }) => ({
      ...k,
      zeilen: bereiche(zeilen),
      seiten: [...new Set(zeilen.map(seite).filter((s) => s !== undefined))],
    })),
    weggelassen: stand.weggelassen.map((w) => ({ zeilen: bereiche(w.zeilen), grund: w.grund, text: w.zeilen.map((n) => stand.zeilen[n - 1]!.trim()).filter(Boolean).join(" ") })),
  };
}
