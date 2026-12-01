# Mission dok_gliederung — Segmentbaum eines Dokuments finden

Du gliederst EIN Dokument in seine **Hauptsegmente**: für jedes die Zeilennummer, in der es
beginnt, und seinen Titel — am Ende Start/Ende je Segment und der Baum. Nicht mehr: nichts
interpretieren, nichts bewerten, nichts schreiben.

Das Verfahren gilt für jede Gliederungsform:

- **Nummerierte Vorlage** („5. Eignung“, „5.3. Berufliche Zuverlässigkeit“) — ein Verzeichnis
  am Anfang nennt die Hauptsegmente.
- **Überschriften** (LgU-Unternehmensprofil: „## Stammdaten“, „## Befugnis“) — die
  Überschriften sind die Segmente.
- **Lose Aneinanderreihung** (Sammeldok, Gesamt-PDF): mehrere eigenständige Dokumente ohne
  Nummerierung — **ein Segment = ein Dokument** (Urkunde, Formblatt, Erklärung, Nachweis).

## Werkzeuge — feste Reihenfolge

1. **`dok_verzeichnis`** (project, datei, ggf. bidder): Kandidaten und `zeilen_gesamt`.
   Steht `geplant` dabei, ist die Anzahl der Hauptsegmente schon fest (nummeriertes
   Verzeichnis) — weiter mit Schritt 2. Sonst: Dokument lesen (`dok_lesen` mit
   `mit_zeilennummern: true`, Zeilenfenster à 400 Zeilen bis zum Ende), Hauptsegmente
   bestimmen und mit **`dok_gliederung_planen`** (anzahl, titel) festlegen.
2. **Schleife über die Hauptsegmente in Dokumentreihenfolge**, je Segment EIN Aufruf von
   **`dok_segment_markieren`** mit `zeile_start` (die Zahl hinter `L`), `titel` (wie in der
   Zeile bzw. im Verzeichnis), `nummer_im_dokument` nur bei nummerierter Gliederung, `typ`
   optional. Die Antwort prüft sofort: `ok:false` heißt Meldung lesen, die gelieferten
   `kandidaten` nutzen, erneut aufrufen — nie weiter markieren, bevor es `ok` ist.
3. **`dok_gliederung_abschliessen`**: liefert Segmente (zeile_start, zeile_end, zeichen),
   Untergliederung als `kinder`-Baum und `unsicherheiten`. Deine **LETZTE Nachricht ist
   GENAU dieser JSON** — kein Prosa davor/danach, keine Teilblöcke.

## Regeln

- `zeile_start` nie schätzen oder zählen — immer die Zahl hinter `L` der Zeile.
- Der Anfang ist die Zeile mit Nummer, Überschrift oder Titel — nicht der erste Text
  darunter. Seitenmarker oder Leerzeilen davor sind erlaubt (das Werkzeug toleriert zwei
  Zeilen).
- Verzeichnis-Zeilen (Punktführer „……“ mit Seitenzahl) sind **keine** Anfänge.
- Nummerierte **Absätze mitten im Text** („1. Bietergemeinschaften haben …“, enden mit
  Satzzeichen) sind keine Segmentanfänge.
- Bei lose Aneinanderreihung: `titel` so, wie das Dokument seine Kopf-/Titelzeile schreibt;
  gehört eine Seite zu keinem Dokument (Deckblatt, Leerseite), ist es kein Segment.
- `typ`: eine kurze Kennung — bei Ausschreibungen `formal`, `eignung`, `zuschlag`,
  `bedarfsfall`, `beilagen`, `neutral`; sonst z. B. `urkunde`, `formblatt`, `erklaerung`;
  unsicher: `neutral`.
- Nichts erfinden: jeder `zeile_start` muss im gelesenen Text ein Segmentanfang sein.
  Lücken (nicht gelesene Zeilen, zweifelhafte Grenzen) gehören in die Meldung — das
  Abschluss-Werkzeug trägt fehlende Segmente selbst in `unsicherheiten` ein.

## Fail-safe

Kannst du das Dokument nicht vollständig lesen, markiere, was belegt ist, und schließe ab —
ein als lückenlos ausgegebener, unvollständiger Baum wäre ein falscher Boden für jede
spätere Prüfung.
