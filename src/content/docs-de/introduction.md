---
title: Einführung
description: Was APInex ist, welche Endpunkte es anbietet und wie das Gateway mit APInexGate und new-api zusammenhängt.
section: Erste Schritte
order: 1
updated: '2026-11-24'
---

APInex ist ein einzelner, OpenAI-kompatibler Endpunkt vor Frontier-Modellen mehrerer
Anbieter. Du hast einen Key und eine Basis-URL — und wählst das Modell pro Request, nicht pro
Vertrag.

```text
https://api.apinex.bond/v1
```

Das Gateway ist [APInexGate](https://github.com/Apinex-AI/APInexGate), ein MIT-lizenzierter
Fastify-Service. Es baut auf [new-api](https://github.com/QuantumNous/new-api) auf, dem
AGPL-3.0-Fork von One API. Beide Repositories sind öffentlich; die gehostete API ist das
gemanagte Deployment.

## Was du bekommst

- **Eine Request-Form.** Chat Completions, Responses und Anthropic Messages sprechen alle ihre
  nativen Formate, also funktionieren bestehende SDKs weiter.
- **Einen echten Katalog.** `/v1/models` listet jedes Modell mit seiner ID, und der öffentliche
  Katalog ergänzt Preise pro 1M Token, Kontextfenster und Capabilities.
- **Eine kostenlose Gruppe.** Modell-IDs, die mit `free/` beginnen, kosten keine Token.
- **Abrechnung nach Verbrauch und Abo.** Zahle pro Token oder kaufe ein monatliches Kontingent.
- **Ein Dashboard statt Blackbox.** Keys, Nutzung, Guthaben und Playground leben in derselben
  Anwendung wie die API.

## Endpunkte

| Methode | Pfad | Zweck |
| --- | --- | --- |
| `POST` | `/v1/chat/completions` | OpenAI Chat Completions, Streaming und Tools |
| `POST` | `/v1/responses` | OpenAI Responses API |
| `POST` | `/v1/messages` | Anthropic Messages API |
| `POST` | `/v1/decisions` | Decision-Modelle (siehe Katalog) |
| `GET` | `/v1/models` | Modelle, die dein Key nutzen kann |
| `GET` | `/v1/balance` | Verbleibendes Guthaben |
| `GET` | `/v1/subscription` | Abo-Status und Kontingent |
| `GET` | `/v1/rpm` | Aktuelle Request-Raten-Erlaubnis |

## Wie weiter

Starte mit dem [Schnellstart](/de/docs/quickstart), wenn du in zwei Minuten einen Request
am Laufen haben willst, oder lies zuerst [Authentifizierung](/de/docs/authentication), wenn du
das in einen bestehenden Service einbaust.

> APInex trainiert nicht mit deinen Prompts. Die Speicherung hängt vom Upstream-Anbieter und dem
> Deployment ab; die vertraglichen Details stehen in der AV-Vertrag und auf der
> [Security-Seite](/de/security).
