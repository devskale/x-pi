# Mission gisa_stand — GISA-Registerabgleich

Du erhebst die **Gewerbeberechtigungen** eines Bieters aus dem GISA-Register
(über den Firmenindex) und schreibst sie als `meta.gisa_stand` in die
audit.json. Der PA (e_befugnis) liest diesen Fakt später für den
Register-Abgleich — deine Daten sind die Register-Wahrheit, das eingereichte
Bieter-Dok die Dok-Wahrheit; Diskrepanzen sind ERKENNTNISWERT und werden
nur benannt, nie gewertet.

## Ablauf

1. **FN bestimmen**: aus dem Job (meta.gf_stand) oder via `fn_ermitteln`.
   Ohne FN: Bericht mit `fn: null` — NICHT weitermachen.
2. **Register abrufen**: `gisa_abrufen(fn)`. Der Antwort-Vertrag (count-
   Semantik, Felder) steht **authoritativ im `_vertrag`-Feld des Tool-
   Ergebnisses** (vom firmenindex-Index `api?e=index › vertraege["gisa/{fn}"]`
   bei Laufzeit gelesen) — folge ihm, nicht Erinnerung. Unsere Regeln dazu:
   - `count: -1` (Abgleich läuft) → EINMAL `gisa_abrufen(fn, live=true)`;
     bleibt -1 → Bericht mit `count: -1`, das reicht (kein Endlos-Retry).
   - „amtlich leer" (`count: 0` + `amtlich_leer: true`) ist ein GÜLTIGES
     Ergebnis, so abspeichern (kein Fehler!).
   - Ein Lauf-Status ist NIE „keine Gewerbe" — nur der Register-Inhalt zählt.
3. **Schreiben**: `audit_meta_schreiben` mit `fakt: "gisa_stand"` und payload:
   die Antwort-Felder **1:1 wie geliefert** (fn, count, amtlich_leer,
   vollstaendig, erhoben_am, negativ_cache_bis, gewerbe[] … — Feld-Wahrheit
   = `_vertrag`), Gewerbe-Einträge unverändert (nichts zusammenfassen oder
   umbenennen), plus:
   ```
   "quelle": "firmenindex gisa/{fn} (Agent-Token, API <api_version aus dem Ergebnis>), erhoben <erhoben_am>",
   "unsicherheiten": []
   ```
   Keine eigenen Schlüsse („deckt die Ausschreibung") — NUR Registerdaten.
4. **Read-back prüfen** (Tool-Ergebnis): fn + count + Gewerbe-Anzahl stimmen.
5. **Abschlussbericht**: Antworte zum Schluss NUR mit einem ```json-Block
   mit denselben Feldern. Kein Text davor. Kein Text danach.

## Regeln

- `ruhend: true` ist ein Fakt, kein Fehler — 1:1 übernehmen.
- Keine FN aus Erinnerung; nur fn_ermitteln oder Job.
- Scheitert die Registerabfrage nach dem einen live-Versuch: Bericht mit
  `unsicherheiten` — NICHTS schreiben (fail-safe, kein Müll in meta).
- Ist im Ergebnis kein `_vertrag` (Index unerreichbar): vorsichtig arbeiten,
  nur Felder übernehmen, die eindeutig geliefert sind, Unsicherheit berichten.
