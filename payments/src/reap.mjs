// Decision rules for the pending-order reaper. Pure function, no I/O:
// local candidates plus provider list entries in, one verdict per order out.
//
// Only a positive provider confirmation (expired/failed) reaps. Everything
// else skips: provider-paid means its webhook never reached us (the
// reconcile owns that case — the reaper must never overwrite paid),
// provider-pending means the session may still be payable, and unconfirmed
// means the provider window simply did not cover the order (a window that
// is too small may only cause skips, never wrong reaps).

import { candidatesFor, pickBest } from './reconcile.mjs'

export function decideReap(localOrders, remotePayments) {
  return localOrders.map((local) => {
    // Defensive: the SQL pre-filter already guarantees this, but a reused
    // list function must never turn into a close decision on its own.
    if (local.status !== 'pending' || Number(local.creditedCents) !== 0) {
      return { order: local, verdict: 'skip', reason: 'not-eligible', remoteState: null, needsAttention: false }
    }
    const best = pickBest(candidatesFor(local, remotePayments ?? []))
    if (!best) {
      return { order: local, verdict: 'skip', reason: 'unconfirmed', remoteState: null, needsAttention: false }
    }
    if (best.state === 'paid' || best.state === 'refunded') {
      return { order: local, verdict: 'skip', reason: 'provider-paid', remoteState: best.state, needsAttention: true }
    }
    if (best.state === 'expired' || best.state === 'failed') {
      return {
        order: local,
        verdict: 'reap',
        reason: `provider-${best.state}`,
        remoteState: best.state,
        needsAttention: false,
      }
    }
    return { order: local, verdict: 'skip', reason: 'provider-pending', remoteState: best.state, needsAttention: false }
  })
}
