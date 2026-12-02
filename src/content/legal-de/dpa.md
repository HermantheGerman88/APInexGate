---
title: Auftragsverarbeitungsvertrag
description: Vorlagen-Auftragsverarbeitungsvertrag für Kunden, die über das APInex-Gateway personenbezogene Daten verarbeiten.
updated: '2026-11-24'
---

> **Vorlagenhinweis.** Dieser AV-Vertrag ist ein Ausgangspunkt. Er muss vervollständigt, von
> Rechtsbeistand geprüft und von beiden Parteien unterzeichnet werden, bevor er Wirkung
> entfaltet. Felder in Klammern sind Platzhalter.

## 1. Parteien

Verantwortlicher: [Name und Anschrift des Kunden]  
Auftragsverarbeiter: [Name und Anschrift des Anbieters]

## 2. Gegenstand

Der Auftragsverarbeiter stellt Gateway-Zugang zu KI-Modellanbietern bereit. Der Verantwortliche
bestimmt Zwecke der Verarbeitung und Inhalte der Requests. Die Verarbeitung besteht aus
Übertragung von Prompts und Completions, Authentifizierung von Requests, Messung der Nutzung und
Führen von Betriebs-Logs.

- **Dauer:** Laufzeit des Hauptvertrags.
- **Kategorien betroffener Personen:** Nutzer des Verantwortlichen sowie Personen, deren Daten in
  Requests vorkommen.
- **Kategorien personenbezogener Daten:** in Prompts übermittelte Inhalte, Kontokennungen,
  technische Request-Metadaten.
- **Besondere Kategorien:** Der Verantwortliche darf besondere Kategorien von Daten nicht ohne
  separate schriftliche Vereinbarung übermitteln.

## 3. Weisungen

Der Auftragsverarbeiter handelt nur auf dokumentierte Weisungen des Verantwortlichen,
einschließlich Übermittlungen in Drittländer, sofern das Recht nichts anderes verlangt.
Weisungen folgen der Konfiguration des Service (gewählte Modelle, Speichereinstellungen).

## 4. Vertraulichkeit

Zur Datenverarbeitung befugte Personen sind zur Vertraulichkeit verpflichtet und im
Datenschutz unterwiesen.

## 5. Sicherheitsmaßnahmen

Der Auftragsverarbeiter hält angemessene technische und organisatorische Maßnahmen vor,
einschließlich TLS bei der Übertragung, Zugangskontrolle für Admin-Systeme, keybasierte
Authentifizierung, Protokollierung administrativer Handlungen und regelmäßiger Prüfung der
Subunternehmer. Anhang [X] beschreibt die Maßnahmen im Detail.

## 6. Subunternehmer

Der Verantwortliche genehmigt die in Anhang [Y] gelisteten Subunternehmer. Der
Auftragsverarbeiter informiert vorab über Änderungen und gibt dem Verantwortlichen Gelegenheit
zum Widerspruch. Modellanbieter sind Subunternehmer für den Inferenzschritt; der Verantwortliche
wählt je Request, welcher Anbieter genutzt wird.

## 7. Unterstützung

Der Auftragsverarbeiter unterstützt den Verantwortlichen bei Betroffenenanfragen, bei
Sicherheitsvorfällen und bei Datenschutz-Folgenabschätzungen — unter Berücksichtigung von Art
der Verarbeitung und der dem Auftragsverarbeiter vorliegenden Informationen.

## 8. Meldung von Verletzungen

Der Auftragsverarbeiter meldet dem Verantwortlichen unverzüglich nach Kenntnisnahme eine
Verletzung des Schutzes personenbezogener Daten und liefert die Informationen, die der
Verantwortliche für seine Meldepflichten braucht.

## 9. Löschung und Rückgabe

Zum Vertragsende löscht der Auftragsverarbeiter personenbezogene Daten nach Wahl des
Verantwortlichen, sofern keine gesetzliche Aufbewahrung greift. Backups werden im regulären
Rotationszyklus bereinigt.

## 10. Prüfungen

Der Verantwortliche kann die Einhaltung dieses AV-Vertrags mit angemessener Ankündigung, zu
Geschäftszeiten und ohne Störung des Betriebs prüfen. Wo ein aktueller unabhängiger Bericht
existiert, genügt er dem Prüfrecht, sofern nicht konkrete Gründe eine Vor-Ort-Prüfung verlangen.

## 11. Internationale Übermittlungen

Übermittlungen außerhalb des EWR stützen sich auf einen Angemessenheitsbeschluss oder die
EU-Standardvertragsklauseln, einschließlich der in Anhang [Z] beschriebenen erforderlichen
ergänzenden Maßnahmen.

## 12. Verantwortung

Der Verantwortliche bleibt für die Rechtmäßigkeit der Verarbeitung und für die Inhalte der
Requests verantwortlich. Der Auftragsverarbeiter verantwortet die eigenständige Verarbeitung des
Modellanbieters jenseits der dokumentierten Weisungen nicht.
