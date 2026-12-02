---
title: Modelle und Gruppen
description: Wie Modell-IDs, die kostenlose Gruppe, Preiseinheiten und Capabilities im Katalog funktionieren.
section: Erste Schritte
order: 4
updated: '2026-11-24'
---

Jeder Request benennt ein Modell über seine Katalog-ID, zum Beispiel `free/gemini-3.8-flash` oder
`claude-sonnet-5.5`.

## Gruppen

Der Katalog hat zwei Abrechnungsgruppen:

| Gruppe | ID-Muster | Abrechnung |
| --- | --- | --- |
| Kostenlos | `free/...` | Keine Kosten pro Token; ein Kontingentgewicht greift |
| Gemessen | Einfache IDs, z. B. `gpt-6.2-sol` | Input und Output werden pro 1M Token bepreist |

Manche kostenlosen IDs spiegeln ein kostenpflichtiges Modell. Das ergibt ein nützliches Muster:
Prototyp gegen `free/deepseek-v4.1-flash`, dann denselben Code auf `deepseek-v4.1-flash`
umstellen, wenn du die Garantien der bezahlten Spur brauchst.

## Modelle listen

```bash
curl https://api.apinex.bond/v1/models \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

Die Antwort listet die Modelle, die dein Konto nutzen kann. Der öffentliche Katalog
([/de/models](/de/models)) zeigt zusätzlich Preise, Kontextfenster und Capabilities und wird aus
dem öffentlichen Endpunkt `https://apinex.bond/api/public/models` erzeugt.

## Katalogfelder lesen

| Feld | Bedeutung |
| --- | --- |
| `contextWindow` | Maximaler Kontext, z. B. `1M` Token |
| `supportsTools` | Das Modell akzeptiert Tool-/Funktionsdefinitionen |
| `supportsVision` | Das Modell akzeptiert Bild-Content-Parts |
| `dollarsPer1M` / `outputDollarsPer1M` | Listenpreis pro 1M Input-/Output-Token (USD) |
| `discountDollarsPer1M` | Aktueller Aktionspreis, sofern veröffentlicht |
| `health` | `live`, `partial` oder `unavailable` beim letzten Check |
| `weight` | Kontingentgewicht der kostenlosen Gruppe |

Preise gelten pro 1M Token ohne Steuern. Ein Modell mit Rabatt zeigt aktuellen und
Listenpreis; berechnet wird der aktuelle Preis.

## Ein Modell wählen

Eine praktische Reihenfolge:

1. **Starte kostenlos.** Nimm ein `free/`-Modell, das die Capabilities unterstützt, die du brauchst.
2. **Miss Qualität.** Nutze dein eigenes Eval-Set; öffentliche Benchmarks passen selten zu deinen Daten.
3. **Vergleiche Preise.** Die [Vergleichsseite](/de/compare) stellt vier Modelle nebeneinander.
4. **Prüfe Kontext und Latenz.** Ein 1M-Token-Fenster ist bei einem 2K-Token-Prompt verschenkt, und ein
   Reasoning-Modell kann für einen Klassifizierer das falsche Werkzeug sein.

## Capabilities

Capabilities kommen aus dem Katalog, nicht aus Vermutungen. Wenn `supportsTools` false ist,
akzeptiert das Modell keine `tools` und weist Tool-Definitionen zurück. Kostenlose Aliase und
kostenpflichtige Modelle können sich hier unterscheiden, selbst wenn der Name gleich aussieht.

## Modellseiten

Jedes Modell hat eine Seite unter `/de/models/<slug>` mit lauffertigem Snippet, Kostenrechner,
Kontextfenster, Capabilities, Health und verwandten Modellen. Nutze den **Copy-ID**-Button gegen
Tippfehler — Modell-IDs sind case-sensitiv.
