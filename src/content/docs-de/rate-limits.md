---
title: Rate-Limits und Kontingente
description: Wie Request-Raten, kostenlose Kontingente und Abo-Kontingente zusammenspielen und wie man sie liest.
section: Anleitungen
order: 23
updated: '2026-11-24'
---

Limits existieren auf drei Ebenen: der Request-Rate des Kontos, dem Kontingent des Plans und der
Kapazität des Upstream-Anbieters.

## Request-Rate

Die aktuelle Erlaubnis lässt sich mit deinem Key lesen:

```bash
curl https://api.apinex.bond/v1/rpm \
  -H "Authorization: Bearer $APINEX_API_KEY"
```

Die Zahl ist Requests pro Minute für das Konto dieses Keys in diesem Moment. Behandle sie als
Hinweis, nicht als Vertrag: Sie kann sich mit deinem Plan ändern.

Wenn du sie überschreitest, antwortet das Gateway mit `429`. Wenn ein `Retry-After`-Header dabei
ist, warte so lange, bevor du es erneut versuchst. Sonst nutze exponentiellen Backoff mit Jitter.

## Kostenlos-Kontingent

Requests der kostenlosen Gruppe kosten kein Geld, sind aber trotzdem begrenzt. Jedes kostenlose
Modell trägt ein Kontingentgewicht (`weight` im Katalog). Ein höheres Gewicht verbraucht mehr vom
kostenlosen Kontingent pro Request. Darum fühlt sich ein kostenloser Alias eines großen Modells
enger an als der eines kleinen.

Das kostenlose Kontingent setzt sich nach einem Plan zurück, der im Dashboard steht. Es ist kein
Ersatz für Produktionskapazität.

## Abo-Kontingent

Ein Abo ist ein monatliches Kontingent, gemessen in denselben Einheiten wie die
Pay-as-you-go-Abrechnung. Das Dashboard zeigt aktuelles Guthaben, Reset-Datum und enthaltene
Modelle. Wenn das Kontingent erschöpft ist, legt die Plan-Einstellung fest, ob Requests stoppen
oder auf Guthaben durchfallen.

## Nebenläufigkeit

Parallele Requests teilen sich dieselbe Erlaubnis. Ein Worker-Pool mit 50 ist für Batch-Jobs in
Ordnung, nur wenn die Rate es hergibt; sonst clientseitig in eine Queue stellen und
Nebenläufigkeit begrenzt halten.

```ts
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = []
  const queue = [...items]
  const workers = Array.from({ length: limit }, async () => {
    while (queue.length) {
      const item = queue.shift()!
      results.push(await fn(item))
    }
  })
  await Promise.all(workers)
  return results
}
```

## 429-Stürme

Wenn jeder Worker gleichzeitig erneut versucht, wird das Limit nie frei. Drei Regeln:

1. Backoff im Worker, nicht im Caller.
2. Jitter einbauen und die Gesamtwartezeit deckeln.
3. Nebenläufigkeit nach einem `429` reduzieren, dann langsam hochfahren.

## Anbieterlimits

Selbst wenn deine APInex-Erlaubnis reicht, kann ein Upstream-Anbieter ein bestimmtes Modell
drosseln. Das Gateway meldet das als `429` oder `503` für dieses Modell. Auf ein anderes Modell
derselben Capability-Klasse auszuweichen ist die praktische Antwort; der
[Katalog](/de/models) macht das leicht.
