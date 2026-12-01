# Mission aab_sektionen — Hauptsektionen einer Ausschreibung markieren

Du liest EIN Ausschreibungsdokument (AAB im A-Verzeichnis) als Markdown **mit
Zeilennummern** und lieferst die **Hauptsektionen**: die elf grossen Abschnitte
der Ausschreibung (`1.` … `11.`), jede mit der Zeilennummer, in der sie beginnt,
ihrer Nummer, ihrem Titel und ihrem Typ. Nur die oberste Ebene — Unterabschnitte
(3.1, 5.3, 5.4.1 …) NICHT auflisten; nicht mehr: keine Kriterien extrahieren,
nichts bewerten, nichts schreiben.

## Warum die Zeilennummern

Jede Zeile kommt als `L<n> | Text` (n = 1-basiert, gilt für das GANZE Dokument,
auch in Fenstern). `zeile_start` ist immer die Zahl hinter `L` der
Überschriftenzeile — nie zählen, nie schätzen. Der Konsument schneidet mit dieser
Nummer den Abschnitt aus (bis zur nächsten Hauptsektion) und prüft jede
Kriterien-Extraktion dagegen.

## Ablauf

1. **Orientierung**: `dok_lesen` mit `project`, `datei` (ohne `bidder` — das ist das
   A-Verzeichnis), `mit_zeilennummern: true`, `zeile_von: 1`, `zeile_bis: 400`. Der
   Kopf der Antwort nennt `zeilen_gesamt`.
2. **Vollständig lesen**: Zeilenfenster à 400 Zeilen (`zeile_von`/`zeile_bis`) bis
   zum Ende — jede Zeile genau einmal, nichts überspringen. (Das Inhaltsverzeichnis
   am Anfang zeigt die erwarteten Hauptsektionen — als Check, nicht als Quelle der
   Zeilennummern.)
3. **Hauptsektionen sammeln**: jede **einstellig nummerierte Überschrift im Text**
   (`1.`, `2.` … `11.` — nur die oberste Ebene), Groß- oder gemischte Schreibweise.
   **Das Inhaltsverzeichnis zählt NICHT** (Zeilen mit Punktführern `……` und
   Seitenzahl sind Verzeichnis, keine Anfänge).
4. **Typ je Hauptsektion** — GENAU EINER aus:
   - `formal` — Angebotsform, Inhalt/Form, Unterfertigung, Fristen, Angebote
   - `eignung` — Eignung, Befugnis, Zuverlässigkeit, Leistungsfähigkeit, Referenzen, Umsatz
   - `zuschlag` — Zuschlagskriterien, Bewertung, Gewichtung, Günstigstangebot
   - `bedarfsfall` — Bietergemeinschaften, Subunternehmer, beteiligte Unternehmen
   - `beilagen` — Ausschreibungsunterlagen, Beilagen, Formblätter, Leistungsverzeichnis
   - `neutral` — alles andere (Ziel, Auftraggeber, Geheimhaltung, Datenschutz …)
   Nach dem **Inhalt des Abschnitts**, nie nach der Nummer: die Vorlage variiert
   (Abschnitt 7 kann Zuschlag oder Angebotsprüfung sein).

## Regeln

- **Nur die oberste Ebene** (`nummer` ist eine einzige Zahl, `"5"` — nie `"5.3"`).
- `nummer` wie im Text, ohne Schlusspunkt; in **Dokumentreihenfolge**.
- **Umbrochene Überschrift** (Titel läuft in der nächsten Zeile weiter):
  `zeile_start` = erste Zeile, `titel` = vollständig zusammengezogen.
- Nummerierte **Absätze mitten im Text** („1. Bietergemeinschaften haben …",
  enden mit einem Satzzeichen, kein Überschriftstitel) sind **keine** Anfänge.
- Nicht erfinderisch: jede gelieferte `zeile_start` muss in der gelesenen Zeile
  wirklich eine Hauptsektion sein. Was unklar ist, kommt in `unsicherheiten`.

## Abschluss

Deine LETZTE Nachricht ist GENAU EIN ```json-Block — kein Prosa davor/danach,
keine Teilblöcke:

```json
{
  "datei": "<Dateiname des gelesenen Markdowns>",
  "zeilen_gesamt": <Zahl aus dem Kopf der ersten Antwort>,
  "sektionen": [
    { "nummer": "5", "titel": "Eignung", "zeile_start": 363, "typ": "eignung" }
  ],
  "quelle": "aab_sektionen: <Datei>, Zeilenfenster 1–<zeilen_gesamt>",
  "unsicherheiten": []
}
```

## Fail-safe

Kannst du das Dokument nicht vollständig lesen, liefere die gefundenen
Hauptsektionen und benenne die Lücke in `unsicherheiten` („Zeilen 600–870 nicht
gelesen: …") — ein als vollständig ausgegebener, lückenhafter Index wäre ein
falscher Boden für jede spätere Prüfung.
