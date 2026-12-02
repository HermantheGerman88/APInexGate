---
title: Self-Hosting
description: "Betreibe APInexGate auf eigener Infrastruktur — Voraussetzungen, Deployment-Form und Betriebshinweise."
section: Betrieb
order: 30
updated: '2026-11-24'
---

Die gehostete API ist ein gemanagtes Deployment von
[APInexGate](https://github.com/Apinex-AI/APInexGate), das du auch selbst betreiben kannst.
Self-Hosting ist die richtige Wahl, wenn Daten in deinem Netz bleiben müssen, wenn du einen
privaten Modellmix brauchst oder wenn du ein White-Label-Produkt baust.

## Was APInexGate ist

- Ein Fastify-Service mit SQLite-Storage.
- OpenAI Chat Completions, Responses, Anthropic Messages und Decision-Endpunkte.
- Abo- und Nutzungsabrechnung mit Operator-Dashboard.
- MIT-lizenziert. Das Upstream-Projekt `new-api`, auf dem es aufbaut, ist AGPL-3.0 — prüfe beide
  Lizenzen, bevor du einen modifizierten Build verteilst.

## Voraussetzungen

| Komponente | Hinweise |
| --- | --- |
| Node.js | Aktuelles LTS; die `package.json` des Repositorys ist maßgeblich |
| SQLite | Eine Datei auf einem persistenten Volume; sichern, nicht auf ephemeren Storage legen |
| Reverse Proxy | Caddy, nginx oder Traefik für TLS und Streaming |
| Upstream-Keys | Ein Key pro Anbieter, an den du routen willst |

## Deployment-Form

1. Repository klonen und Dependencies mit dem Lockfile installieren.
2. Beispiel-Umgebungsdatei kopieren und Upstream-Provider-Keys sowie Admin-Zugangsdaten
   eintragen. Das Repository-README ist Source of Truth für Variablennamen.
3. Service hinter einem Reverse Proxy starten und bestätigen, dass `/v1/models` antwortet.
4. Key im Operator-Dashboard erstellen und eine Test-Completion senden.
5. SQLite-Datei auf ein gesichertes Volume legen und eine nächtliche Kopie einplanen.

```bash
git clone https://github.com/Apinex-AI/APInexGate.git
cd APInexGate
npm ci
cp .env.example .env   # then edit .env
npm run build
npm start
```

Kommandos können sich zwischen Releases unterscheiden — lies das README im Tag, den du deployst.

## Streaming durch einen Proxy

Streaming ist der übliche Self-Hosting-Fehler. Für nginx:

```nginx
location /v1/ {
  proxy_pass http://apinexgate:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 300s;
}
```

## Betriebshinweise

- **Backups.** SQLite ist eine einzelne Datei: Kopiere sie bei gestopptem Service oder nutze die
  SQLite-Backup-API. Teste das Zurückspielen.
- **Upgrades.** Pinne einen Tag, lies das Changelog, sichere, dann deploye. Schemaänderungen kommen vor.
- **Secrets.** Upstream-Provider-Keys leben in der Service-Umgebung, nie in den öffentlichen
  Einstellungen des Dashboards.
- **Observability.** Halte Access-Logs mit Statuscodes und Latenz; alerte auf 5xx-Rate und auf
  Upstream-Authentifizierungsfehler.
- **Kapazität.** Eine Instanz mit SQLite reicht für ein Team. Für horizontale Skalierung brauchst du
  eine geteilte Datenbank und einen Plan für Sessions — betreibe nicht zwei Writer gegen eine
  SQLite-Datei.

## Gehostet versus selbst gehostet

| | Gehostete API | Selbst gehostet |
| --- | --- | --- |
| Setup | Key in zwei Minuten | Infrastruktur und Upgrades |
| Abrechnung | Pro Token oder Abo | Deine Anbieterkosten |
| Datenpfad | Durch APInex | Bleibt in deinem Netz |
| Support | Best-Effort inklusive, vertraglich im Enterprise | Community und dein eigenes Team |

Wenn du das selbst gehostete Gateway betrieben haben willst, ist das das Enterprise-Deployment,
das wir pro Engagement scopen — siehe [Enterprise](/de/enterprise).
