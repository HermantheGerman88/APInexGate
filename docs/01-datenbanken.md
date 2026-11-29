# 1. Datenbanken (APInexGate)

Stand: 29.11.2026, verifiziert im Repo (`server/db.ts`, `.gitignore`, `data/`).

## Was hier läuft: SQLite, nicht Postgres

Das Gateway nutzt **SQLite** über `better-sqlite3` (`^13.0.2`):

| Einstellung | Default | Beschreibung |
| --- | --- | --- |
| `DB_PATH` | `./data/gateway.sqlite` | Pfad zur Live-DB |
| `DATA_DIR` | `./data` | Wurzel für DB + Logs |
| `SQLITE_INTEGRITY_CHECK` | leer (aus) | Extra-Integritätsprüfung beim Start, beliebiger Wert schaltet ein |

Aktuell liegt `data/gateway.sqlite` plus `-shm`/`-wal` vor — das heißt, es gab
zuletzt eine laufende Instanz mit WAL-Modus. **Keine zweite Instanz auf
derselben Datei starten** (WAL + zwei Writer = Korruptionsrisiko).

## Regeln (stehen auch in `.gitignore`, hier zur Erinnerung)

- `data/*.sqlite*` und `data/activity-logs/` werden **nie committet**.
- Deploy darf **nie** eine `*.sqlite` über eine laufende API kopieren
  (rsync auf WAL-DBs korrumpiert). Ablauf: Dienst stoppen → Datei tauschen →
  Dienst starten — oder Backup einspielen (nächster Punkt).
- `proxy.txt`, `providers.json`, `models.json` sind ebenfalls ignoriert
  (Secrets / Operator-Exports).

## Backup / Restore (online-sicher)

Datei kopieren ist bei WAL-DBs unsicher. Stattdessen:

```sh
sqlite3 data/gateway.sqlite ".backup 'backup-gateway-2026-11-29.sqlite'"
```

Restore: Dienst stoppen, Backup an `DB_PATH` legen, Dienst starten,
`SQLITE_INTEGRITY_CHECK=1` für einen Lauf setzen.

## Abgrenzung

Der Payments-Stack (separater Worktree) nutzt Postgres 17 + Adminer mit
Trigger-Ledger. Das ist eine **andere Baustelle** und gilt hier nicht.
