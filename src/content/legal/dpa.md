---
title: Data processing agreement
description: Template data processing agreement for customers who process personal data through the APInex gateway.
updated: '2026-11-24'
---

> **Template notice.** This DPA is provided as a starting point. It must be completed, reviewed by
> counsel and signed by both parties before it has effect. Bracketed fields are placeholders.

## 1. Parties

Controller: [Customer legal name, address]  
Processor: [Provider legal name, address]

## 2. Subject matter

The processor provides gateway access to AI model providers. The controller determines the
purposes of processing and the content of requests. Processing consists of transmitting prompts
and completions, authenticating requests, metering usage and keeping operational logs.

- **Duration:** the term of the main agreement.
- **Categories of data subjects:** the controller's users and any persons whose data appears in
  requests.
- **Categories of personal data:** content submitted in prompts, account identifiers, technical
  request metadata.
- **Special categories:** the controller must not submit special-category data without a separate
  written agreement.

## 3. Instructions

The processor acts only on documented instructions of the controller, including transfers to third
countries, unless required otherwise by law. Instructions follow the configuration of the service
(selected models, retention settings).

## 4. Confidentiality

Persons authorised to process data are bound to confidentiality and instructed on data protection.

## 5. Security measures

The processor maintains appropriate technical and organisational measures, including TLS in
transit, access control for administrative systems, key-based authentication, logging of
administrative actions and regular review of subprocessors. Annex [X] describes the measures in
detail.

## 6. Subprocessors

The controller authorises the use of the subprocessors listed in Annex [Y]. The processor informs
the controller of changes in advance and gives the controller the opportunity to object. Model
providers are subprocessors for the inference step; the controller selects which provider is used
per request.

## 7. Assistance

The processor supports the controller in responding to data subject requests, in security
incidents and in data protection impact assessments, taking into account the nature of the
processing and the information available to the processor.

## 8. Breach notification

The processor notifies the controller without undue delay after becoming aware of a personal data
breach, and provides the information necessary for the controller's notification duties.

## 9. Deletion and return

At the end of the agreement the processor deletes personal data at the controller's choice, unless
statutory retention applies. Backups are purged on the regular rotation cycle.

## 10. Audits

The controller may audit compliance with this DPA with reasonable notice, during business hours
and without disrupting operations. Where a current independent report exists, it satisfies the
audit right unless concrete grounds require an on-site review.

## 11. International transfers

Transfers outside the EEA are based on an adequacy decision or the EU Standard Contractual Clauses,
including the required supplementary measures described in Annex [Z].

## 12. Responsibility

The controller remains responsible for the lawfulness of the processing and for the content of
requests. The processor is not responsible for the model provider's independent processing beyond
the documented instructions.
