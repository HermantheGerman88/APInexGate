// Compares local orders against provider-side payment lists and the ledger.
//
// The webhooks are the fast path; this is the safety net for the slow path:
// a lost webhook, a provider dashboard refund, an order the provider settled
// differently than we recorded, or money the provider confirmed but the
// ledger never booked. Pure function, no I/O, so the rules are unit-testable
// without a database or provider credentials.
//
// Local order shape (from listOrdersForReconcile):
//   { id, provider, status, amountCents, creditedCents, refundedCents,
//     providerOrderId, providerPaymentId, topupCents, reversalCents, ... }
// where topupCents sums the order's topup rows and reversalCents sums its
// refund/chargeback rows (as a positive amount).
//
// Remote entry shape (produced by each provider's listPayments):
//   { provider, orderId, providerOrderId, providerPaymentId, state, amountCents }
// where state is one of 'paid' | 'refunded' | 'pending' | 'failed' | 'expired'.
//
// Finding types:
//   missing_webhook - the provider moved money we never heard about
//                     (paid/refunded remotely, still pending/failed/expired
//                     locally, or paid locally but refunded remotely)
//   state_diverged  - both sides settled, but disagree about the outcome
//                     (we credited money the provider says was never paid)
//   amount_mismatch - same order, different amount
//   provider_only   - the provider lists a paid/refunded payment we have no
//                     local order for
//   local_only      - a locally paid/refunded order the provider list does
//                     not contain (window too small, or manual/test order)
//   ledger_topup_mismatch   - credited_cents has no matching topup row(s)
//   ledger_refund_mismatch  - refunded_cents has no matching refund/chargeback row(s)
//
// Notices (info, never fail the run):
//   pending_without_provider - a pending order the provider list does not
//                     contain (abandoned checkout or a stuck session worth
//                     a glance in the daily report)

const STATE_RANK = { refunded: 4, paid: 3, failed: 2, expired: 2, pending: 1 }

function sameRef(left, right) {
  return typeof left === 'string' && left.length > 0 && left === right
}

// sameRef already rejects anything but two equal non-empty strings, so no
// outer null guards: all three disjuncts behave identically.
// Exported for the pending reaper: the same triple-ref match must decide in
// both jobs, never two matchers that can drift apart.
export function candidatesFor(local, remotePayments) {
  return remotePayments.filter(
    (remote) =>
      remote.provider === local.provider &&
      (sameRef(remote.orderId, local.id) ||
        sameRef(remote.providerOrderId, local.providerOrderId) ||
        sameRef(remote.providerPaymentId, local.providerPaymentId)),
  )
}

export function pickBest(candidates) {
  let best = null
  for (const candidate of candidates) {
    if (!best || (STATE_RANK[candidate.state] ?? 0) > (STATE_RANK[best.state] ?? 0)) best = candidate
  }
  return best
}

function finding(type, local, remote, detail) {
  return {
    type,
    provider: local?.provider ?? remote?.provider ?? null,
    // Paired findings carry the local id (the provider may know the order
    // under a different ref or not at all); provider_only falls back to the
    // provider-known order id.
    orderId: local?.id ?? remote?.orderId ?? null,
    localStatus: local?.status ?? null,
    remoteState: remote?.state ?? null,
    amountCents: local?.amountCents ?? null,
    remoteAmountCents: remote && Number.isFinite(remote.amountCents) ? remote.amountCents : null,
    remoteRef: remote ? (remote.orderId ?? remote.providerOrderId ?? remote.providerPaymentId ?? null) : null,
    detail,
  }
}

function checkPair(local, remote) {
  const findings = []
  if (Number.isFinite(remote.amountCents) && remote.amountCents !== local.amountCents) {
    findings.push(finding('amount_mismatch', local, remote, `lokal ${local.amountCents} cent, Provider ${remote.amountCents} cent`))
  }
  // Pending is not terminal, but like failed/expired it means no money moved
  // on the provider side — the money states are only paid and refunded.
  const noMoneyAtProvider = remote.state === 'failed' || remote.state === 'expired' || remote.state === 'pending'
  if (local.status === 'paid') {
    if (remote.state === 'refunded') {
      findings.push(finding('missing_webhook', local, remote, 'Provider meldet Erstattung, lokal noch als bezahlt geführt'))
    } else if (noMoneyAtProvider) {
      findings.push(
        finding('state_diverged', local, remote, `lokal bezahlt, Provider meldet '${remote.state}' — Guthaben ohne Deckung?`),
      )
    }
  } else if (local.status === 'refunded') {
    // A provider session/invoice legitimately stays 'paid' after a refund;
    // only a non-payment on the provider side contradicts the reversal.
    if (noMoneyAtProvider) {
      findings.push(
        finding('state_diverged', local, remote, `lokal erstattet, Provider meldet '${remote.state}' — Erstattung ohne Zahlung?`),
      )
    }
  } else {
    // Locally pending/failed/expired: anything the provider settled for money
    // means its webhook never reached us.
    if (remote.state === 'paid' || remote.state === 'refunded') {
      findings.push(
        finding(
          'missing_webhook',
          local,
          remote,
          `Provider meldet '${remote.state}', lokal noch '${local.status}' — Webhook fehlt`,
        ),
      )
    }
  }
  return findings
}

// The third side of the triangle: provider and order may agree, but the
// money never reached the wallet (or left it without a reversal row).
// Runs for every local order, matched or not — a missing topup is a finding
// even when the provider list simply does not cover the order.
function checkLedger(local) {
  const findings = []
  // Number() coerces numeric strings; missing values become NaN and fail
  // closed — silently skipping an order we cannot verify would hide money.
  if (Number(local.topupCents) !== Number(local.creditedCents)) {
    findings.push(
      finding(
        'ledger_topup_mismatch',
        local,
        null,
        `gutgeschrieben ${local.creditedCents} cent, Topup-Zeilen ${local.topupCents} cent`,
      ),
    )
  }
  if (Number(local.reversalCents) !== Number(local.refundedCents)) {
    findings.push(
      finding(
        'ledger_refund_mismatch',
        local,
        null,
        `erstattet ${local.refundedCents} cent, Gegenbuchungen ${local.reversalCents} cent`,
      ),
    )
  }
  return findings
}

export function reconcileOrders(localOrders, remotePayments) {
  const findings = []
  const notices = []
  const matchedRemote = new Set()

  for (const local of localOrders) {
    findings.push(...checkLedger(local))
    const best = pickBest(candidatesFor(local, remotePayments))
    if (!best) {
      // No counterpart: only money-relevant locally. A pending order the
      // provider never saw is usually an abandoned checkout — worth listing
      // in the daily report (a stuck session looks exactly the same), but
      // never an alarm on its own.
      if (local.status === 'paid' || local.status === 'refunded') {
        findings.push(finding('local_only', local, null, 'lokal bezahlt/erstatet, in der Provider-Liste nicht enthalten'))
      } else if (local.status === 'pending') {
        notices.push({
          type: 'pending_without_provider',
          provider: local.provider,
          orderId: local.id,
          amountCents: local.amountCents,
          createdAt: local.createdAt ?? null,
          detail: 'offen, kein Provider-Eintrag im Fenster',
        })
      }
      continue
    }
    matchedRemote.add(best)
    findings.push(...checkPair(local, best))
  }

  for (const remote of remotePayments) {
    if (matchedRemote.has(remote)) continue
    // Unmatched remote rows for open checkouts are normal (customer still on
    // the provider page). Only moved money without a local order is a finding.
    if (remote.state === 'paid' || remote.state === 'refunded') {
      const detail =
        remote.orderId != null
          ? `Order ${remote.orderId} ist dem Provider bekannt, lokal fehlt sie`
          : `Provider-Referenz ${remote.providerOrderId ?? remote.providerPaymentId} ist lokal unbekannt`
      findings.push(finding('provider_only', null, remote, detail))
    }
  }

  const byType = {}
  for (const entry of findings) byType[entry.type] = (byType[entry.type] ?? 0) + 1
  return {
    findings,
    notices,
    // No finding/notice counts here: findings.length and notices.length say
    // the same thing without a second bookkeeping that can drift apart.
    stats: { localOrders: localOrders.length, remoteEntries: remotePayments.length, byType },
  }
}
