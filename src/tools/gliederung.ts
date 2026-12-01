/** GliederungFinder — Segmentbaum eines Dokuments, rein (Stand als Parameter, kein pi, kein Netz).
 *
 * Gültig für jedes Dokument, das in Segmente gegliedert ist — wie auch immer es gegliedert ist:
 *  - nummerierte Vorlage („5. Eignung“, „5.3. Berufliche Zuverlässigkeit“) — das Verzeichnis
 *    mit Punktführern liefert Anzahl und Soll-Titel, die Zeile beginnt mit der Nummer;
 *  - Überschriften (LgU-Unternehmensprofil: „## Stammdaten“) — die Überschriften-Zeilen sind
 *    die Kandidaten, die Zeile trägt den Titel;
 *  - lose Aneinanderreihung (Sammeldok: Einzel Dokumente ohne Nummerierung) — der Agent liest
 *    und nennt Anzahl und Titel, die Zeile trägt den Titel des jeweiligen Dokuments.
 *
 * Ablauf (User 2026-12-01): erst die ANZAHL der Segmente aus dem Dokument holen, dann je
 * Segment den Anfang markieren und sofort prüfen, am Ende die Segmente herauslösen
 * (Start/Ende) und den Baum aufbauen. Jede Markierung ist ein kleiner Schritt mit
 * sofortiger Rückmeldung — made for kleine Modelle: nie ein großes JSON über das ganze
 * Dokument auf einmal raten.
 */

export type GeplanteGliederung = {
  anzahl: number;
  titel: string[];
  /** Nummern im Dokument je Soll-Segment, wenn das Verzeichnis sie nennt; sonst null. */
  nummern: string[] | null;
  quelle: "verzeichnis" | "ueberschriften" | "agent";
};

export type Markierung = {
  /** Laufende Nummer im Baum (1…N) — vom Werkzeug vergeben, nicht die Nummer im Dokument. */
  nummer: string;
  /** Nummer, sofern das Dokument sie trägt („5“, „5.3“); sonst null. */
  nummer_im_dokument: string | null;
  titel: string;
  zeile_start: number;
  typ: string;
  zeile_text: string;
};

export type GliederungsStand = {
  datei: string;
  parser: string;
  verzeichnis: "A" | "B";
  /** Zeilen des Dokuments (ohne Frontmatter) — die Basis der Zeilennummern. */
  lines: string[];
  frontmatter_zeilen: number;
  geplant: GeplanteGliederung | null;
  markiert: Markierung[];
};

export type UeberschriftKandidat = { zeile: number; ebene: number; titel: string };
export type VerzeichnisEintrag = { nummer: string; titel: string };

const TOC_LEADER_RE = /\.{5,}\s*(?:\d{1,3})?\s*$/;
const NUMBERED_RE = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?\s+(\S.*)$/;
const MARKDOWN_RE = /^(#{1,6})\s+(\S.*)$/;

export function neuerStand(doc: {
  datei: string;
  parser: string;
  verzeichnis: "A" | "B";
  text: string;
  frontmatter_zeilen: number;
}): GliederungsStand {
  return {
    datei: doc.datei,
    parser: doc.parser,
    verzeichnis: doc.verzeichnis,
    lines: doc.text.split("\n"),
    frontmatter_zeilen: doc.frontmatter_zeilen,
    geplant: null,
    markiert: [],
  };
}

/** Titel einer Zeile ohne Markdown-Rauten und ohne führende Nummer. */
export const zeilenTitel = (line: string): string =>
  line.replace(MARKDOWN_RE, "$2").replace(/^\s*\d{1,2}(?:\.\d{1,2}){0,2}\.?\s+/, "").trim();

/** Nummer einer Zeile, sofern sie eine trägt („5.3.“ → „5.3“). */
export const zeilenNummer = (line: string): string | null =>
  NUMBERED_RE.exec(line.trim())?.[1] ?? null;

/**
 * Kandidaten für Schritt 1: Verzeichniseinträge (Zeilen mit Punktführern, einstellige Nummer)
 * und Markdown-Überschriften (mit Ebene) außerhalb des Verzeichnisblocks.
 */
export function kandidaten(lines: string[]): {
  verzeichnis: VerzeichnisEintrag[];
  /** Verzeichnis mit Punktführern OHNE Nummern (LgU: „Stammdaten……“) — nur die Titel. */
  verzeichnis_titel: string[];
  ueberschriften: UeberschriftKandidat[];
} {
  const verzeichnis: VerzeichnisEintrag[] = [];
  const verzeichnisTitel: string[] = [];
  const seen = new Set<string>();
  let tocVon = -1;
  let tocBis = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!TOC_LEADER_RE.test(line)) continue;
    const head = line.replace(/\.{5,}.*$/, "").trim();
    const match = NUMBERED_RE.exec(head);
    if (match && !match[1]!.includes(".") && !seen.has(match[1]!)) {
      seen.add(match[1]!);
      verzeichnis.push({ nummer: match[1]!, titel: match[2]!.trim() });
    } else if (!match && head.length >= 3 && head.length <= 80) {
      verzeichnisTitel.push(head);
    }
    if (tocVon === -1) tocVon = i;
    tocBis = i;
  }
  const ueberschriften: UeberschriftKandidat[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i >= tocVon && i <= tocBis) continue;
    const match = MARKDOWN_RE.exec(lines[i]!.trim());
    if (match) ueberschriften.push({ zeile: i + 1, ebene: match[1]!.length, titel: match[2]!.trim() });
  }
  return { verzeichnis, verzeichnis_titel: verzeichnisTitel, ueberschriften };
}

/**
 * Schritt 1: Anzahl und Soll-Titel. Herkunft: Verzeichnis (≥ 3 nummerierte Einträge),
 * sonst Überschriften-Kandidaten einer Ebene (die häufigste), sonst der Agent (`anzahl`).
 */
export function planen(stand: GliederungsStand, agent: { anzahl?: number; titel?: string[] } = {}): GeplanteGliederung {
  const { verzeichnis, verzeichnis_titel: verzeichnisTitel, ueberschriften } = kandidaten(stand.lines);
  if (verzeichnis.length >= 3) {
    stand.geplant = {
      anzahl: verzeichnis.length,
      titel: verzeichnis.map((e) => e.titel),
      nummern: verzeichnis.map((e) => e.nummer),
      quelle: "verzeichnis",
    };
    return stand.geplant;
  }
  if (Number.isInteger(agent.anzahl) && agent.anzahl! > 0) {
    // Der Agent hat entschieden (lose Aneinanderreihung, Auswahl aus den Überschriften) — das gewinnt.
    const anzahl = agent.anzahl!;
    stand.geplant = { anzahl, titel: Array.from({ length: anzahl }, (_, i) => (agent.titel ?? [])[i] ?? ""), nummern: null, quelle: "agent" };
    return stand.geplant;
  }
  if (verzeichnisTitel.length >= 3) {
    stand.geplant = { anzahl: verzeichnisTitel.length, titel: verzeichnisTitel, nummern: null, quelle: "verzeichnis" };
    return stand.geplant;
  }
  if (ueberschriften.length >= 3) {
    const haeufigste = meistebene(ueberschriften);
    const haupt = ueberschriften.filter((u) => u.ebene === haeufigste);
    stand.geplant = { anzahl: haupt.length, titel: haupt.map((u) => u.titel), nummern: null, quelle: "ueberschriften" };
    return stand.geplant;
  }
  const anzahl = Number.isInteger(agent.anzahl) && agent.anzahl! > 0 ? agent.anzahl! : 0;
  stand.geplant = { anzahl, titel: Array.from({ length: anzahl }, (_, i) => (agent.titel ?? [])[i] ?? ""), nummern: null, quelle: "agent" };
  return stand.geplant;
}

const meistebene = (liste: UeberschriftKandidat[]): number => {
  const zaehler = new Map<number, number>();
  for (const u of liste) zaehler.set(u.ebene, (zaehler.get(u.ebene) ?? 0) + 1);
  return [...zaehler.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
};

/** Seitenmarker beider Parser und einfache Trennlinien — kein Inhalt. */
const istSeitenmarker = (line: string): boolean => /^(<!-- page \d+ -->|---+.*---+|\f)$/.test(line) || /^--- Seite \d+ ---$/.test(line);

const norm = (v: string): string => v.toLowerCase().replace(/[„""'®]/g, "").replace(/\s+/g, " ").trim();
const aehnlich = (a: string, b: string): boolean => {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const kuerzer = x.length <= y.length ? x : y;
  const laenger = kuerzer === x ? y : x;
  return kuerzer.length >= 8 && laenger.startsWith(kuerzer);
};

/** Zeile ist der Anfang des Abschnitts: sie trägt seine Nummer oder seinen Titel. */
export function istAbschnittsanfang(zeileText: string, titel: string, nummerImDokument: string | null): boolean {
  const trimmed = zeileText.trim();
  if (nummerImDokument) {
    const escaped = nummerImDokument.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`^${escaped}\\s*$|^${escaped}\\.?(\\s|$)`).test(trimmed.replace(/^#{1,6}\s*/, ""))) return true;
  }
  return titel.trim().length > 0 && aehnlich(zeilenTitel(trimmed), titel);
}

/** Zeilen, die für einen Abschnitt in Frage kommen: mit seiner Nummer beginnend oder seinem Titel ähnlich. */
export function kandidatenFuer(stand: GliederungsStand, titel: string, nummerImDokument: string | null): UeberschriftKandidat[] {
  const out: UeberschriftKandidat[] = [];
  for (let i = 0; i < stand.lines.length; i++) {
    const line = stand.lines[i]!;
    if (TOC_LEADER_RE.test(line) || line.trim().length === 0 || line.length > 130) continue;
    const istUeberschrift = MARKDOWN_RE.test(line.trim()) || (zeilenNummer(line) !== null && !/[.!?]$/.test(line.trim()));
    if (!istUeberschrift) continue;
    if (istAbschnittsanfang(line, titel, nummerImDokument)) out.push({ zeile: i + 1, ebene: MARKDOWN_RE.exec(line.trim())?.[1]!.length ?? 0, titel: zeilenTitel(line) });
  }
  return out.slice(0, 6);
}

export type MarkierungsErgebnis =
  | { ok: true; nummer: string; titel: string; zeile_text: string; erwartet_naechste: string | null; bisher: number }
  | { ok: false; fehler: string; zeile_text?: string; kandidaten?: UeberschriftKandidat[] };

/**
 * Schritt 2 (je Hauptabschnitt): Anfang markieren und SOFORT prüfen — Reihenfolge,
 * Zeile existiert, Zeile liegt nach der vorigen, Zeile ist der Abschnittsanfang
 * (Nummer oder Titel). Bei Abweichung Kandidaten statt stiller Korrektur.
 */
export function markieren(
  stand: GliederungsStand,
  eingabe: { titel?: unknown; zeile_start?: unknown; nummer_im_dokument?: unknown; typ?: unknown }
): MarkierungsErgebnis {
  const erwartet = stand.markiert.length + 1;
  if (stand.geplant && stand.markiert.length >= stand.geplant.anzahl) {
    return { ok: false, fehler: `alle ${stand.geplant.anzahl} Hauptabschnitte sind schon markiert — jetzt abschließen` };
  }
  const sollTitel = (stand.geplant?.titel ?? [])[stand.markiert.length] ?? "";
  const titel = typeof eingabe.titel === "string" && eingabe.titel.trim() ? eingabe.titel.trim() : sollTitel;
  const sollNummer = stand.geplant?.nummern?.[stand.markiert.length] ?? null;
  const genannteNummer =
    typeof eingabe.nummer_im_dokument === "string" && eingabe.nummer_im_dokument.trim()
      ? eingabe.nummer_im_dokument.trim().replace(/\.+$/, "")
      : null;
  // Führt das Verzeichnis an dieser Stelle eine andere Nummer, ist das der falsche Abschnitt.
  if (sollNummer && genannteNummer && genannteNummer !== sollNummer) {
    return { ok: false, fehler: `Nummer ${genannteNummer} — an dieser Stelle führt das Verzeichnis ${sollNummer} („${sollTitel}“)` };
  }
  const nummerImDokument = genannteNummer ?? sollNummer;
  // Reihenfolge gegen den Plan: an dieser Stelle ist ein anderes Segment vorgesehen — außer
  // die Zeile trägt genau die geplante Nummer (Titelabweichung meldet der Abschluss).
  if (stand.geplant && stand.geplant.quelle !== "ueberschriften" && sollTitel && !aehnlich(titel, sollTitel) && !(sollNummer && nummerImDokument === sollNummer)) {
    return {
      ok: false,
      fehler: `„${titel}“ — an dieser Stelle ist Segment ${erwartet} „${sollTitel}“ vorgesehen. In Dokumentreihenfolge markieren; stimmt der Plan nicht, neu planen.`,
      kandidaten: kandidatenFuer(stand, sollTitel, sollNummer),
    };
  }
  const zeile = Number(eingabe.zeile_start);
  if (!Number.isInteger(zeile) || zeile < 1 || zeile > stand.lines.length) {
    return {
      ok: false,
      fehler: `zeile_start ${String(eingabe.zeile_start)} liegt außerhalb des Dokuments (1–${stand.lines.length})`,
      kandidaten: kandidatenFuer(stand, titel, nummerImDokument),
    };
  }
  const letzte = stand.markiert[stand.markiert.length - 1];
  if (letzte && zeile <= letzte.zeile_start) {
    return {
      ok: false,
      fehler: `zeile_start ${zeile} liegt nicht nach Abschnitt ${letzte.nummer} („${letzte.titel}“, L${letzte.zeile_start})`,
      kandidaten: kandidatenFuer(stand, titel, nummerImDokument),
    };
  }
  const zeileText = stand.lines[zeile - 1]!.trim();
  // Toleranz: Leerzeilen und Seitenmarker dürfen vor dem Titel stehen — aber nur solche;
  // ein Text zwei Zeilen darunter macht die Zeile nicht zum Anfang.
  const umgebung: string[] = [];
  for (let d = 0; d < 3 && zeile - 1 + d < stand.lines.length; d++) {
    const line = stand.lines[zeile - 1 + d]!.trim();
    if (!line) continue;
    umgebung.push(line);
    if (!istSeitenmarker(line)) break;
  }
  if (!umgebung.some((line) => istAbschnittsanfang(line, titel, nummerImDokument))) {
    return {
      ok: false,
      fehler: `L${zeile} ist nicht der Anfang von „${titel || `Abschnitt ${erwartet}`}“ — dort steht: ${zeileText.slice(0, 80) || "(leer)"}`,
      zeile_text: zeileText,
      kandidaten: kandidatenFuer(stand, titel, nummerImDokument),
    };
  }
  const typVorschlag = typeof eingabe.typ === "string" ? eingabe.typ.trim().toLowerCase() : "";
  const typ = typVorschlag && /^[\w_-]{1,32}$/.test(typVorschlag) ? typVorschlag : "neutral";
  const endgueltig = zeilenNummer(zeileText) || nummerImDokument || zeilenTitel(zeileText);
  stand.markiert.push({
    nummer: String(erwartet),
    nummer_im_dokument: nummerImDokument ?? zeilenNummer(zeileText),
    titel: titel || zeilenTitel(zeileText),
    zeile_start: zeile,
    typ,
    zeile_text: zeileText,
  });
  void endgueltig;
  const naechste = stand.geplant && stand.markiert.length < stand.geplant.anzahl ? String(stand.markiert.length + 1) : null;
  return { ok: true, nummer: String(erwartet), titel: stand.markiert[stand.markiert.length - 1]!.titel, zeile_text: zeileText, erwartet_naechste: naechste, bisher: stand.markiert.length };
}

export type GliederungsKnoten = {
  nummer: string;
  titel: string;
  ebene: number;
  zeile_start: number;
  zeile_end: number;
  zeichen: number;
  typ?: string;
  kinder: GliederungsKnoten[];
};

/** Untergliederung eines Abschnitts: Markdown-Überschriften tieferer Ebene und/oder nummerierte Kinder („5.3“), in Reihenfolge, als Baum. */
export function untergliederung(lines: string[], von: number, bis: number, wurzel: Markierung): GliederungsKnoten[] {
  const rohwerte: Array<{ schluessel: string; ebene: number; zeile: number; titel: string }> = [];
  const wurzelEbene = MARKDOWN_RE.exec(wurzel.zeile_text)?.[1]?.length ?? null;
  const letzteNummer = new Map<string, number>();
  for (let i = von; i < bis; i++) {
    const line = lines[i]!.trim();
    const md = MARKDOWN_RE.exec(line);
    if (md && wurzelEbene !== null && md[1]!.length > wurzelEbene) {
      rohwerte.push({ schluessel: `#L${i + 1}`, ebene: md[1]!.length - wurzelEbene + 1, zeile: i + 1, titel: md[2]!.trim() });
      continue;
    }
    const nr = NUMBERED_RE.exec(line);
    if (!nr || !wurzel.nummer_im_dokument || TOC_LEADER_RE.test(line) || line.length > 130 || /[.!?]$/.test(line)) continue;
    const teile = nr[1]!.split(".");
    const wurzelTeile = wurzel.nummer_im_dokument.split(".");
    if (teile.length <= wurzelTeile.length || teile.slice(0, wurzelTeile.length).join(".") !== wurzel.nummer_im_dokument) continue;
    const elternteil = teile.slice(0, -1).join(".");
    const previous = letzteNummer.get(elternteil);
    const previousRoot = elternteil === wurzel.nummer_im_dokument;
    if (!(previous !== undefined ? Number(teile[teile.length - 1]) > previous : Number(teile[teile.length - 1]) === 1 || previousRoot)) continue;
    letzteNummer.set(elternteil, Number(teile[teile.length - 1]));
    rohwerte.push({ schluessel: nr[1]!, ebene: teile.length - wurzelTeile.length + 1, zeile: i + 1, titel: nr[2]!.trim() });
  }
  const knoten: GliederungsKnoten[] = rohwerte.map((r, i) => ({
    nummer: r.schluessel.startsWith("#L") ? null as unknown as string : r.schluessel,
    titel: r.titel,
    ebene: r.ebene,
    zeile_start: r.zeile,
    zeile_end: rohwerte[i + 1] ? rohwerte[i + 1]!.zeile - 1 : bis,
    zeichen: lines.slice(r.zeile - 1, rohwerte[i + 1] ? rohwerte[i + 1]!.zeile - 1 : bis).join("\n").length,
    kinder: [],
  }));
  // Baum nach Ebene: jeder Knoten unter den letzten offenen Knoten geringerer Ebene.
  const wurzeln: GliederungsKnoten[] = [];
  const stapel: GliederungsKnoten[] = [];
  for (const kind of knoten) {
    while (stapel.length && stapel[stapel.length - 1]!.ebene >= kind.ebene) stapel.pop();
    if (stapel.length) stapel[stapel.length - 1]!.kinder.push(kind);
    else wurzeln.push(kind);
    stapel.push(kind);
  }
  return wurzeln;
}

/**
 * Schritt 3: Abschnitte herauslösen — Ende = Zeile vor dem nächsten Hauptabschnitt
 * (bzw. Dokumentende), Untergliederung als Baum; Lücken (weniger markiert als geplant)
 * stehen in `unsicherheiten`, sie werden nicht geschlossen.
 */
export function abschliessen(stand: GliederungsStand): {
  datei: string;
  zeilen_gesamt: number;
  frontmatter_zeilen: number;
  geplant: { anzahl: number; quelle: string } | null;
  sektionen: GliederungsKnoten[];
  quelle: string;
  unsicherheiten: string[];
} {
  const sektionen: GliederungsKnoten[] = stand.markiert.map((m, i) => {
    const zeileEnde = stand.markiert[i + 1] ? stand.markiert[i + 1]!.zeile_start - 1 : stand.lines.length;
    return {
      nummer: m.nummer_im_dokument ?? m.nummer,
      titel: m.titel,
      ebene: 1,
      zeile_start: m.zeile_start,
      zeile_end: zeileEnde,
      zeichen: stand.lines.slice(m.zeile_start - 1, zeileEnde).join("\n").length,
      typ: m.typ,
      kinder: untergliederung(stand.lines, m.zeile_start, zeileEnde, m),
    };
  });
  const unsicherheiten: string[] = [];
  if (stand.geplant && stand.markiert.length < stand.geplant.anzahl) {
    const fehlend = stand.geplant.titel.slice(stand.markiert.length).map((t, i) => `${stand.markiert.length + i + 1}. ${t}`.trim());
    unsicherheiten.push(`nur ${stand.markiert.length} von ${stand.geplant.anzahl} Hauptabschnitten markiert — fehlt: ${fehlend.join("; ")}`);
  }
  const soll = stand.geplant?.titel ?? [];
  stand.markiert.forEach((m, i) => {
    const sollTitel = soll[i];
    if (sollTitel && !aehnlich(sollTitel, m.titel) && !aehnlich(sollTitel, zeilenTitel(m.zeile_text))) {
      unsicherheiten.push(`${m.nummer}: Titel „${m.titel}“ weicht vom Soll ab („${sollTitel}“)`);
    }
  });
  return {
    datei: stand.datei,
    zeilen_gesamt: stand.lines.length,
    frontmatter_zeilen: stand.frontmatter_zeilen,
    geplant: stand.geplant ? { anzahl: stand.geplant.anzahl, quelle: stand.geplant.quelle } : null,
    sektionen,
    quelle: `dok_gliederung: ${stand.datei}, ${stand.markiert.length} Hauptabschnitte markiert (${stand.geplant?.quelle ?? "agent"}), Basis ohne Frontmatter`,
    unsicherheiten,
  };
}

/** Abschnittstext eines markierten Hauptabschnitts (Start–Ende), optional mit Zeilennummern. */
export function abschnittsText(stand: GliederungsStand, nummer: string, mitZeilennummern = false): string | null {
  const index = stand.markiert.findIndex((m) => m.nummer === nummer.replace(/\.+$/, "") || m.nummer_im_dokument === nummer.replace(/\.+$/, ""));
  if (index === -1) return null;
  const m = stand.markiert[index]!;
  const zeileEnde = stand.markiert[index + 1] ? stand.markiert[index + 1]!.zeile_start - 1 : stand.lines.length;
  const slice = stand.lines.slice(m.zeile_start - 1, zeileEnde);
  return mitZeilennummern ? slice.map((line, i) => `L${m.zeile_start + i} | ${line}`).join("\n") : slice.join("\n");
}
