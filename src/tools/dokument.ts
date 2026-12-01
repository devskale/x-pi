/** Dokument-Leser für Kontext-Tools — rein (Dateisystem als Parameter), testbar ohne pi.
 *
 * Zwei Verzeichnisse, ein Ziel: `A/` (Projekt-Dokumente, Ausschreibungen — ohne Bieter)
 * und `B/<Bieter>/` (Bieter-Dokumente). Von einer PDF der beste Markdown-Zwilling in
 * `md/` (der längste nicht-leere, OCR-fähige Parser gewinnt); `.md` direkt.
 *
 * Fenster: Seitenmarker `<!-- page N -->` (seite_von/seite_bis), Zeichen-Fenster
 * (zeichen_von) oder Zeilenfenster (zeile_von/zeile_bis). Mit `mitZeilennummern` trägt
 * jede Zeile ihre 1-basierte Nummer (`L12 | Text`) — die gemeinsame Adressenbasis zwischen
 * Agent und Auswertung (Mission aab_sektionen: Abschnittsanfänge als Zeilennummern).
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export type LesenParams = {
  project: string;
  bidder?: string;
  datei: string;
  seite_von?: number;
  seite_bis?: number;
  zeichen_von?: number;
  zeile_von?: number;
  zeile_bis?: number;
  mit_zeilennummern?: boolean;
};

export type Dokument = {
  text: string;
  datei: string;
  parser: string;
  verzeichnis: "A" | "B";
  /** Zeilen des abgestreiften YAML-Frontmatters (Parse-Stempel) — Zeilennummern beziehen sich auf den Text DANACH. */
  frontmatter_zeilen: number;
};

export type Fenster = {
  text: string;
  kopf: string;
  details: Record<string, unknown>;
};

/** Pfad-Sicherheit: nur einzelne Namenssegmente, keine '..'-, Schrägstrich- oder Rückstrichteile. */
export function safeSegment(part: string | undefined | null): string | null {
  if (!part || part.includes("..") || part.includes("/") || part.includes("\\")) return null;
  return part;
}

const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;
const stripFrontmatter = (text: string): string => text.replace(FRONTMATTER, "");
const frontmatterZeilen = (raw: string, text: string): number => raw.split("\n").length - text.split("\n").length;

/** Seitenmarker `<!-- page N -->` (pdfplumber) oder `--- Seite N ---` (docling) mit Position. */
export const PAGE_MARKER = /<!-- page (\d+) -->|^--- Seite (\d+) ---/gm;

export function seitenMarkierungen(text: string): Array<{ nr: number; idx: number }> {
  const marks: Array<{ nr: number; idx: number }> = [];
  const page = new RegExp(PAGE_MARKER.source, "gm");
  let m: RegExpExecArray | null;
  while ((m = page.exec(text)) !== null) marks.push({ nr: Number(m[1] ?? m[2]), idx: m.index });
  return marks;
}

/** Dokument lesen: `.md` direkt, sonst der längste nicht-leere Markdown-Zwilling in `md/`. */
export function leseDokument(ofsBase: string, params: LesenParams): Dokument {
  const project = safeSegment(params.project);
  if (!project) throw new Error("ungültiger Projektname");
  const base = params.bidder === undefined ? path.join(ofsBase, project, "A") : (() => {
    const bidder = safeSegment(params.bidder);
    if (!bidder) throw new Error("ungültige Namen");
    return path.join(ofsBase, project, "B", bidder);
  })();
  const verzeichnis = params.bidder === undefined ? "A" : "B";
  if (params.datei.endsWith(".md")) {
    const file = path.join(base, params.datei);
    if (!existsSync(file)) throw new Error(`nicht gefunden: ${params.datei}`);
    const raw = readFileSync(file, "utf8");
    const text = stripFrontmatter(raw);
    return { text, datei: params.datei, parser: "md", verzeichnis, frontmatter_zeilen: frontmatterZeilen(raw, text) };
  }
  const stem = params.datei.replace(/\.[a-z0-9]+$/i, "");
  const mdDir = path.join(base, "md");
  let best: Dokument | null = null;
  if (existsSync(mdDir)) {
    for (const f of readdirSync(mdDir).sort()) {
      if (!f.startsWith(stem) || !f.endsWith(".md")) continue;
      let t = "";
      let fz = 0;
      try {
        const raw = readFileSync(path.join(mdDir, f), "utf8");
        t = stripFrontmatter(raw);
        fz = frontmatterZeilen(raw, t);
      } catch {
        continue;
      }
      if (!best || t.trim().length > best.text.trim().length) {
        // `<stem>.<parser>.md` → parser; sonst der Dateiname.
        const rest = f.slice(stem.length).replace(/\.md$/, "").replace(/^\./, "");
        best = { text: t, datei: f, parser: rest || "md", verzeichnis, frontmatter_zeilen: fz };
      }
    }
  }
  if (!best || !best.text.trim()) throw new Error(`kein lesbarer .md-Zwilling für ${params.datei}`);
  return best;
}

export const ZEICHEN_FENSTER = 40_000;
/** Obergrenze des ungepagten Lesens (Zeichen) — wie bisher; Rest über Fenster. */
export const MAX_UNGEPAGED = 40_000;
/** Obergrenze des ungepagten Lesens MIT Zeilennummern (Zeilen) — ein AAB hat 800–1000. */
export const MAX_ZEILEN_UNGEPAGED = 400;

const zeileMitNummer = (line: string, nr: number): string => `L${nr} | ${line}`;

/**
 * Fenster aus dem Dokument schneiden. Reihenfolge der Kriterien: Seiten → Zeilen → Zeichen;
 * ohne Paging der ganze Text (gedeckelt auf MAX_UNGEPAGED Zeichen, mit Hinweis im Kopf).
 */
export function dokumentFenster(doc: Dokument, params: LesenParams): Fenster {
  const { text } = doc;
  const marks = seitenMarkierungen(text);
  const hatMarker = marks.length > 0;
  const seitenGesamt = hatMarker ? marks[marks.length - 1]!.nr : 0;
  const lines = params.mit_zeilennummern || params.zeile_von !== undefined || params.zeile_bis !== undefined
    ? text.split("\n")
    : [];
  const details: Record<string, unknown> = {
    datei: doc.datei,
    parser: doc.parser,
    verzeichnis: doc.verzeichnis,
    zeichen_gesamt: text.length,
    seiten_gesamt: seitenGesamt,
    hat_seitenmarker: hatMarker,
    ...(lines.length ? { zeilen_gesamt: lines.length } : {}),
    ...(doc.frontmatter_zeilen ? { frontmatter_zeilen: doc.frontmatter_zeilen } : {}),
  };
  const basis = doc.frontmatter_zeilen
    ? ` · Zeilennummern gelten NACH dem Frontmatter (${doc.frontmatter_zeilen} Zeilen Parse-Stempel entfernt)`
    : "";

  const wantsPage = params.seite_von !== undefined || params.seite_bis !== undefined;
  const wantsLines = params.zeile_von !== undefined || params.zeile_bis !== undefined;
  const wantsChars = params.zeichen_von !== undefined;

  if (wantsPage) {
    if (!hatMarker) {
      throw new Error(`keine Seitenmarker in ${doc.datei} — nutze zeichen_von-Fenster (zeichen_gesamt=${text.length})`);
    }
    const von = Math.max(1, params.seite_von ?? 1);
    const bis = Math.min(seitenGesamt, params.seite_bis ?? von);
    let slice = "";
    let startIdx = -1;
    for (let i = 0; i < marks.length; i++) {
      const { nr, idx } = marks[i]!;
      if (nr > bis) break;
      const end = i + 1 < marks.length ? marks[i + 1]!.idx : text.length;
      if (nr >= von) {
        if (startIdx === -1) startIdx = idx;
        slice += text.slice(idx, end);
      }
    }
    if (!slice.trim()) throw new Error(`Seite ${von}–${bis} nicht gefunden (seiten_gesamt=${seitenGesamt})`);
    let out = slice;
    if (params.mit_zeilennummern) {
      // Zeilennummern bleiben die des GANZEN Dokuments (1-basiert).
      const startLine = text.slice(0, startIdx).split("\n").length;
      out = slice.split("\n").map((line, i) => zeileMitNummer(line, startLine + i)).join("\n");
    }
    const kopf = `📄 Seite ${von}–${bis} von ${seitenGesamt} · Zeichen ${slice.length} · Gesamt ${text.length}${params.mit_zeilennummern ? basis : ""}\n\n`;
    return { text: out, kopf, details: { ...details, seite_von: von, seite_bis: bis } };
  }

  if (wantsLines) {
    const von = Math.max(1, params.zeile_von ?? 1);
    const bis = Math.min(lines.length, params.zeile_bis ?? lines.length);
    if (von > bis) throw new Error(`Zeilenfenster leer: ${von}–${bis} (zeilen_gesamt=${lines.length})`);
    const slice = lines.slice(von - 1, bis);
    const out = params.mit_zeilennummern === false
      ? slice.join("\n")
      : slice.map((line, i) => zeileMitNummer(line, von + i)).join("\n");
    const kopf = `📄 Zeile ${von}–${bis} von ${lines.length} · Zeichen ${out.length} · Gesamt ${text.length}${hatMarker ? " (Seitenmarker vorhanden)" : ""}${basis}\n\n`;
    return { text: out, kopf, details: { ...details, zeile_von: von, zeile_bis: bis } };
  }

  if (wantsChars) {
    const von = Math.max(0, Math.floor(params.zeichen_von!));
    const slice = text.slice(von, von + ZEICHEN_FENSTER);
    const kopf = `📄 Zeichen ${von}–${von + slice.length} von ${text.length}${hatMarker ? " (Seitenmarker vorhanden — nutze seite_von/seite_bis)" : " (keine Seitenmarker)"}\n\n`;
    return { text: slice, kopf, details: { ...details, zeichen_von: von } };
  }

  if (params.mit_zeilennummern) {
    const slice = lines.slice(0, MAX_ZEILEN_UNGEPAGED);
    const out = slice.map((line, i) => zeileMitNummer(line, i + 1)).join("\n");
    const gekuerzt = slice.length < lines.length;
    const kopf = `📄 Zeile 1–${slice.length} von ${lines.length} · Zeichen ${out.length} · Gesamt ${text.length}${gekuerzt ? " — GEKÜRZT, weitere Zeilen mit zeile_von/zeile_bis" : ""}${basis}\n\n`;
    return { text: out, kopf, details: { ...details, gekuerzt } };
  }

  // Ungepagt ohne Zeilennummern: wie bisher der rohe Text (Mission preis_check liest
  // Tabellen wörtlich) — kein Kopf, Deckel MAX_UNGEPAGED.
  const slice = text.slice(0, MAX_UNGEPAGED);
  return { text: slice, kopf: "", details: { ...details, gekuerzt: slice.length < text.length } };
}
