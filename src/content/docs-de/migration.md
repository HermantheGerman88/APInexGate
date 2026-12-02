---
title: Migrationsleitfaden
description: Wechsle von OpenAI oder Anthropic zu APInex, indem du zwei Werte änderst, und verifiziere danach.
section: Anleitungen
order: 24
updated: '2026-11-24'
---

Es gibt kein SDK zu installieren. Migration ist eine Konfigurationsänderung plus ein
Verifikationsdurchlauf.

## Von OpenAI

```diff
 const client = new OpenAI({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.openai.com/v1',
+  baseURL: 'https://api.apinex.bond/v1',
 })
```

```diff
-const completion = await client.chat.completions.create({ model: 'gpt-5', ... })
+const completion = await client.chat.completions.create({ model: 'gpt-6.2-sol', ... })
```

Halte die Modell-ID in der Konfiguration, damit du Modelle ohne Codeänderung wechseln kannst.

## Von Anthropic

```diff
 const client = new Anthropic({
   apiKey: process.env.APINEX_API_KEY,
-  baseURL: 'https://api.anthropic.com',
+  baseURL: 'https://api.apinex.bond',
 })
```

Das Anthropic-SDK hängt `/v1/messages` selbst an, daher hat die Basis-URL kein `/v1`-Suffix. Siehe
[Anthropic Messages](/de/docs/anthropic-messages).

## Von Azure OpenAI oder einem selbst gehosteten Gateway

Jeder Client, der eine Basis-URL akzeptiert, funktioniert. Wenn dein Client einen
Deployment-Namen im Pfad verlangt, behalte die Pfadform, die dein Client erwartet, und setze das
Modellfeld auf die APInex-Modell-ID. Teste einen Request, bevor du Traffic migrierst.

## Verifikationscheckliste

1. **Modelle listen** mit `GET /v1/models` und dem neuen Key. Fehlt das gewünschte Modell,
   enthält es Konto oder Plan nicht.
2. **Nicht-streamenden Request senden.** Prüfen, dass `usage` vorhanden ist.
3. **Streamenden Request** durch deinen echten Proxy senden. Bestätigen, dass Chunks inkrementell
   ankommen statt alle auf einmal.
4. **Tools und Vision ausüben**, wenn du sie nutzt. Capability-Flags gelten pro Modell.
5. **Error-Handling prüfen.** Ein `401` darf nicht erneut versucht werden; ein `429` muss.
6. **Outputs vergleichen** auf einem kleinen Eval-Set, bevor du Production-Traffic umziehst.

## Was sich im Verhalten ändert

- **Modellnamen.** Katalog-IDs sind ein eigener Namespace. `free/...`-IDs sind am günstigsten
  und am stärksten begrenzt.
- **Limits.** Deine Raten-Erlaubnis gilt pro Konto, nicht pro Anbietervereinbarung.
- **Latenz.** Ein zusätzlicher Hop existiert. Für die meisten Anwendungen ist er Rauschen; miss
  ihn, wenn du latenzgebunden bist.
- **Datenhandhabung.** Das Gateway reicht an den Upstream-Anbieter durch. Die Speicherung hängt
  von diesem Anbieter und dem Deployment ab — lies vor regulierten Workloads die
  [Security-Seite](/de/security).

## Rollback

Weil Migration Konfiguration ist, ist Rollback es auch. Behalte die bisherige Basis-URL und den
Key in deinem Secret-Store, bis der neue Pfad einen vollen Geschäftszyklus sauber gelaufen ist.
