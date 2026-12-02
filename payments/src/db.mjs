// Database access for the payments service. Every money movement happens in
// one transaction and is protected twice: payment_events dedupes provider
// events, credit_ledger allows exactly one topup per order (unique index).

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUniqueViolation(error) {
  return error && error.code === '23505'
}

// Returns the account id, creating the account when the gateway reports usage
// for an address that never bought credit.
async function ensureUser(client, email) {
  const existing = await client.query('select id from users where lower(email) = lower($1)', [email])
  if (existing.rows.length) return existing.rows[0].id
  await client.query('insert into users (email) values ($1) on conflict (lower(email)) do nothing', [email])
  const created = await client.query('select id from users where lower(email) = lower($1)', [email])
  return created.rows[0].id
}

export function createRepository(pool) {
  async function transaction(work) {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const result = await work(client)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw error
    } finally {
      client.release?.()
    }
  }

  // Books the delta between the cumulative reversed amount and what is already
  // recorded. Re-reads the order under lock so a deferred refund applied during
  // the paid event sees the freshly credited amount.
  async function bookRefund(client, orderId, { kind, refundTotalCents, note, provider, disputeFeeCents }) {
    const found = await client.query(
      `select id, user_id, status, credited_cents, refunded_cents
         from orders where id = $1 for update`,
      [orderId],
    )
    const order = found.rows[0]
    if (!order) return { result: 'order_not_found' }

    const credited = Number(order.credited_cents)
    if (credited <= 0) return { result: 'unpaid' }
    const already = Number(order.refunded_cents)
    // Stripe reports a cumulative amount; NOWPayments sends none at all (its
    // refund is the whole payment), so null means "everything credited".
    const requested =
      refundTotalCents === null || refundTotalCents === undefined
        ? credited
        : Math.max(0, Math.floor(Number(refundTotalCents) || 0))
    // A won dispute pays back still-reversed money, never more. Reason stays
    // 'chargeback' so the row nets in reversalCents and pairs in admin_refunds.
    if (kind === 'reinstated') {
      const delta = Math.min(requested, already)
      if (delta <= 0) return { result: 'no_new_refund', refundedCents: already }
      const next = already - delta
      const nextStatus = next === 0 ? 'paid' : order.status
      await client.query(`update orders set refunded_cents = $2, status = $3 where id = $1`, [
        order.id,
        next,
        nextStatus,
      ])
      await client.query(
        `insert into credit_ledger (user_id, order_id, delta_cents, reason, note)
         values ($1, $2, $3, 'chargeback', $4)`,
        [order.user_id, order.id, delta, note],
      )
      return { result: 'reinstated', refundedCents: delta, orderStatus: nextStatus }
    }
    // Never reverse more than was actually credited to the wallet.
    const target = Math.min(requested, credited)
    const delta = target - already
    if (delta <= 0) return { result: 'no_new_refund', refundedCents: already }

    const nextStatus = target >= credited ? 'refunded' : order.status
    await client.query(
      `update orders
          set refunded_cents = $2,
              status = $3,
              refunded_at = coalesce(refunded_at, now())
        where id = $1`,
      [order.id, target, nextStatus],
    )
    await client.query(
      `insert into credit_ledger (user_id, order_id, delta_cents, reason, note)
       values ($1, $2, $3, $4, $5)`,
      [order.user_id, order.id, -delta, kind === 'chargeback' ? 'chargeback' : 'refund', note],
    )
    // The dispute fee never arrives as a webhook (Stripe bills it on the
    // payout), so book it here as its own row: the ledger must show the full
    // damage, not just the reversed credit. Exactly once per order — created
    // and funds_withdrawn both pass through here. Won disputes keep the fee
    // row: Stripe does not pay the fee back. delta is always positive here:
    // zero deltas returned early above, so no delta check is needed.
    if (kind === 'chargeback' && provider === 'stripe') {
      const fee = Math.floor(Number(disputeFeeCents) || 0)
      if (fee <= 0) return { result: kind, refundedCents: delta, orderStatus: nextStatus }
      await client.query(
        `insert into credit_ledger (user_id, order_id, delta_cents, reason, note)
         select $1, $2, $3, 'manual_adjustment', $4
          where not exists (
            select 1 from credit_ledger
             where order_id = $2 and reason = 'manual_adjustment' and note like 'stripe dispute fee%'
          )`,
        [order.user_id, orderId, -fee, `stripe dispute fee ${note}`],
      )
    }
    return { result: kind, refundedCents: delta, orderStatus: nextStatus }
  }

  // A refund that arrived before the payment was credited is kept, not dropped.
  // A reinstatement needs credited money to pay back (and deferred_refunds.kind
  // accepts just refund/chargeback), so it waits for nothing and answers unpaid.
  async function deferRefund(client, { provider, eventId, eventType, kind, orderId, providerPaymentId, refundTotalCents, payload }) {
    if (kind === 'reinstated') return { result: 'unpaid' }
    if (!orderId && !providerPaymentId) return { result: 'unmatched' }
    // `null` means "the whole credit" (NOWPayments); an explicit zero is not a
    // refund at all and must not be replayed later.
    let total = null
    if (refundTotalCents !== null && refundTotalCents !== undefined) {
      total = Math.floor(Number(refundTotalCents) || 0)
      if (total <= 0) return { result: 'no_new_refund', refundedCents: 0 }
    }
    await client.query(
      `insert into deferred_refunds
         (provider, event_id, event_type, kind, order_id, provider_payment_id, refund_total_cents, payload)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       on conflict (provider, event_id) do nothing`,
      [
        provider,
        eventId,
        eventType,
        kind,
        orderId ?? null,
        providerPaymentId ?? null,
        total,
        JSON.stringify(payload ?? {}),
      ],
    )
    return { result: 'deferred' }
  }

  // Applies everything that waited for this payment, oldest first. Matching by
  // provider payment id covers events that carried no order id at all.
  async function applyDeferredRefunds(client, { provider, orderId, providerPaymentId, disputeFeeCents }) {
    const pending = await client.query(
      `select id, kind, refund_total_cents, event_id
         from deferred_refunds
        where applied_at is null
          and provider = $1
          and (order_id = $2 or ($3::text is not null and provider_payment_id = $3))
        order by created_at, id
        for update`,
      [provider, orderId, providerPaymentId ?? null],
    )
    let applied = 0
    for (const row of pending.rows) {
      const outcome = await bookRefund(client, orderId, {
        kind: row.kind,
        refundTotalCents: row.refund_total_cents === null ? null : Number(row.refund_total_cents),
        note: `${provider} ${row.event_id}`,
        provider,
        disputeFeeCents,
      })
      if (outcome.result === 'refund' || outcome.result === 'chargeback') applied += 1
      await client.query(
        `update deferred_refunds set applied_at = now(), resolution = 'applied' where id = $1`,
        [row.id],
      )
    }
    return applied
  }

  // A deferred refund to an order that can never be paid (expired/failed) is
  // orphaned: no paid event will ever pull it in. Close it with a resolution
  // instead of deleting it, so the row stays auditable. Rows without an order
  // stay open unless --include-unmapped is passed: a payment that matches by
  // provider payment id may still arrive.
  async function findCloseableDeferredRefunds(client, { days, includeUnmapped }) {
    const candidates = await client.query(
      `select d.id, d.event_id, d.provider, d.order_id, d.provider_payment_id,
              d.created_at,
              floor(extract(epoch from now() - d.created_at) / 3600)::int as age_hours,
              o.status as order_status, u.email
         from deferred_refunds d
         left join orders o on o.id = d.order_id
         left join users u on u.id = o.user_id
        where d.applied_at is null
          and d.created_at < now() - make_interval(days => $1::int)
          and (o.status in ('expired', 'failed') or ($2::boolean and d.order_id is null))
        order by d.created_at, d.id`,
      [days, includeUnmapped],
    )
    return candidates.rows
  }

  async function closeAbandonedDeferredRefunds({ days = 7, includeUnmapped = false } = {}) {
    return transaction(async (client) => {
      const closed = await client.query(
        `update deferred_refunds d
            set applied_at = now(), resolution = 'abandoned'
           from orders o
          where d.applied_at is null
            and d.order_id = o.id
            and o.status in ('expired', 'failed')
            and d.created_at < now() - make_interval(days => $1::int)
          returning d.id, d.event_id, d.provider`,
        [days],
      )
      let unmapped = { rows: [] }
      if (includeUnmapped) {
        unmapped = await client.query(
          `update deferred_refunds
              set applied_at = now(), resolution = 'abandoned'
            where applied_at is null
              and order_id is null
              and created_at < now() - make_interval(days => $1::int)
            returning id, event_id, provider`,
          [days],
        )
      }
      return { closed: closed.rows.length + unmapped.rows.length, rows: [...closed.rows, ...unmapped.rows] }
    })
  }

  async function listCloseableDeferredRefunds({ days = 7, includeUnmapped = false } = {}) {
    const client = await pool.connect()
    try {
      return findCloseableDeferredRefunds(client, { days, includeUnmapped })
    } finally {
      client.release?.()
    }
  }

  // Orders to compare against the provider lists: read-only, newest last so
  // the report reads chronologically. `since` bounds the window to what the
  // provider list pages actually cover.
  async function listOrdersForReconcile({ provider = null, since = null } = {}) {
    const conditions = []
    const params = []
    if (provider) {
      params.push(provider)
      conditions.push(`o.provider = $${params.length}`)
    }
    if (since) {
      params.push(new Date(since).toISOString())
      conditions.push(`o.created_at >= $${params.length}::timestamptz`)
    }
    const result = await pool.query(
      `select o.id, o.provider, o.status, o.amount_cents, o.credited_cents, o.refunded_cents,
              o.provider_order_id, o.provider_payment_id, o.created_at, o.paid_at,
              coalesce((
                select sum(l.delta_cents) from credit_ledger l
                 where l.order_id = o.id and l.reason = 'topup'
              ), 0)::bigint as topup_cents,
              coalesce((
                select -sum(l.delta_cents) from credit_ledger l
                 where l.order_id = o.id and l.reason in ('refund', 'chargeback')
              ), 0)::bigint as reversal_cents
         from orders o${conditions.length ? ` where ${conditions.join(' and ')}` : ''}
        order by o.created_at`,
      params,
    )
    return result.rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      status: row.status,
      amountCents: Number(row.amount_cents),
      creditedCents: Number(row.credited_cents),
      refundedCents: Number(row.refunded_cents),
      providerOrderId: row.provider_order_id,
      providerPaymentId: row.provider_payment_id,
      createdAt: row.created_at,
      paidAt: row.paid_at,
      topupCents: Number(row.topup_cents),
      reversalCents: Number(row.reversal_cents),
    }))
  }

  // Pre-filter for the pending reaper: old, still open, nothing credited.
  // Never a close decision on its own — the script reaps only after the
  // provider positively confirms expired/failed (see src/reap.mjs).
  async function listReapablePendingOrders({ days }) {
    const result = await pool.query(
      `select o.id, o.provider, o.status, o.amount_cents, o.credited_cents,
              o.provider_order_id, o.provider_payment_id, o.created_at
         from orders o
        where o.status = 'pending'
          and o.credited_cents = 0
          and o.created_at < now() - ($1::text || ' days')::interval
        order by o.created_at, o.id`,
      [days],
    )
    return result.rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      status: row.status,
      amountCents: Number(row.amount_cents),
      creditedCents: Number(row.credited_cents),
      providerOrderId: row.provider_order_id,
      providerPaymentId: row.provider_payment_id,
      createdAt: row.created_at,
    }))
  }

  async function listOpenDeferredRefunds() {
    const result = await pool.query(
      `select d.id, d.provider, d.event_id, d.event_type, d.kind, d.order_id, d.provider_payment_id,
              d.refund_total_cents, d.created_at,
              floor(extract(epoch from now() - d.created_at) / 3600)::int as age_hours,
              o.status as order_status, u.email
         from deferred_refunds d
         left join orders o on o.id = d.order_id
         left join users u on u.id = o.user_id
        where d.applied_at is null
        order by d.created_at, d.id`,
    )
    return result.rows
  }

  return {
    transaction,
    closeAbandonedDeferredRefunds,
    listCloseableDeferredRefunds,
    listOpenDeferredRefunds,
    listOrdersForReconcile,
    listReapablePendingOrders,

    // `clientKey` is the buyer's idempotency key: the unique index turns a
    // double click or retry into the same order. Losing the insert race is not
    // an error, it returns the row the winner created.
    async createOrder({ email, provider, amountCents, currency, metadata, clientKey = null }) {
      return transaction(async (client) => {
        let user = await client.query('select id from users where lower(email) = lower($1)', [email])
        if (!user.rows.length) {
          try {
            user = await client.query('insert into users (email) values ($1) returning id', [email])
          } catch (error) {
            if (!isUniqueViolation(error)) throw error
            // Lost a race against a concurrent checkout for a new address.
            user = await client.query('select id from users where lower(email) = lower($1)', [email])
          }
        }
        const userId = user.rows[0].id
        const order = await client.query(
          `insert into orders (user_id, provider, amount_cents, currency, metadata, client_key)
           values ($1, $2, $3, $4, $5::jsonb, $6)
           on conflict (client_key) where client_key is not null do nothing
           returning id, status, amount_cents, currency, created_at,
                     metadata->>'checkout_url' as checkout_url`,
          [userId, provider, amountCents, currency, JSON.stringify(metadata || {}), clientKey],
        )
        if (order.rows.length) return { ...order.rows[0], userId, email, reused: false }

        const existing = await client.query(
          `select o.id, o.user_id, o.status, o.amount_cents, o.currency, o.created_at,
                  o.metadata->>'checkout_url' as checkout_url, u.email
             from orders o
             join users u on u.id = o.user_id
            where o.client_key = $1`,
          [clientKey],
        )
        if (!existing.rows.length) throw new Error('client key conflicted but no order was found')
        return { ...existing.rows[0], email: existing.rows[0].email, reused: true }
      })
    },

    async getOrderByClientKey(clientKey) {
      const result = await pool.query(
        `select o.id, o.user_id, o.status, o.amount_cents, o.currency, o.created_at,
                o.metadata->>'checkout_url' as checkout_url, u.email
           from orders o
           join users u on u.id = o.user_id
          where o.client_key = $1`,
        [clientKey],
      )
      return result.rows[0] || null
    },

    // Used when the client sent no key: a second click on the same page must
    // still not open a second invoice.
    async findReusableOrder({ email, provider, amountCents, maxAgeSeconds }) {
      const result = await pool.query(
        `select o.id, o.user_id, o.status, o.amount_cents, o.currency, o.created_at,
                o.metadata->>'checkout_url' as checkout_url, u.email
           from orders o
           join users u on u.id = o.user_id
          where o.status = 'pending'
            and o.provider = $1
            and o.amount_cents = $2
            and lower(u.email) = lower($3)
            and o.metadata ? 'checkout_url'
            and o.created_at > now() - make_interval(secs => $4::int)
          order by o.created_at desc
          limit 1`,
        [provider, amountCents, email, maxAgeSeconds],
      )
      return result.rows[0] || null
    },

    // A failed or abandoned attempt must not block its key forever.
    async releaseClientKey(orderId) {
      await pool.query('update orders set client_key = null where id = $1', [orderId])
    },

    async getCheckoutState(orderId) {
      const result = await pool.query(
        `select status, metadata->>'checkout_url' as checkout_url from orders where id = $1`,
        [orderId],
      )
      return result.rows[0] || null
    },

    async attachCheckout(orderId, providerOrderId, checkoutUrl) {
      await pool.query(
        `update orders set provider_order_id = $2, metadata = metadata || $3::jsonb where id = $1`,
        [orderId, providerOrderId, JSON.stringify({ checkout_url: checkoutUrl })],
      )
    },

    async setOrderStatus(orderId, status) {
      await pool.query(`update orders set status = $2 where id = $1 and status = 'pending'`, [orderId, status])
    },

    async getOrder(orderId) {
      const result = await pool.query(
        `select o.id, o.provider, o.status, o.amount_cents, o.currency, o.credited_cents,
                o.refunded_cents, o.refunded_at, o.created_at, o.paid_at, o.crypto_asset, o.crypto_amount,
                u.email, u.balance_cents
           from orders o
           join users u on u.id = o.user_id
          where o.id = $1`,
        [orderId],
      )
      return result.rows[0] || null
    },

    // What a buyer may see about their own order: state and amount, never the
    // account email or the wallet balance. The order UUID is the capability.
    async getPublicOrder(orderId) {
      const result = await pool.query(
        `select id as "orderId", provider, status, amount_cents as "amountCents",
                currency, paid_at as "paidAt"
           from orders where id = $1`,
        [orderId],
      )
      return result.rows[0] || null
    },

    // Usage ingestion. One event per gateway request, deduplicated by
    // request_id; the ledger row is written only after the event row was
    // actually inserted, so a replay can never double-charge. A retry with a
    // different amount is reported as a conflict (first write wins); anything
    // else that already exists is a duplicate and books nothing — even a row
    // without completion stamp (processed_at null, e.g. written by old code
    // during a version skew). Rebooking such a row could double-charge, so
    // first-wins applies to it as well.
    //
    // Accounts are resolved first and the batch is sorted by user_id before any
    // row is locked. Overlapping batches therefore take the same lock order,
    // which is what keeps Postgres from deadlocking on interleaved accounts.
    async ingestUsage({ gateway, events }) {
      return transaction(async (client) => {
        let accepted = 0
        let duplicates = 0
        let conflicts = 0
        let billedCents = 0
        let unbilledCents = 0

        const userIdByEmail = new Map()
        for (const event of events) {
          if (!userIdByEmail.has(event.email)) {
            userIdByEmail.set(event.email, await ensureUser(client, event.email))
          }
        }
        const ordered = events
          .map((event, index) => ({ event, index, userId: userIdByEmail.get(event.email) }))
          .sort((left, right) =>
            left.userId === right.userId ? left.index - right.index : left.userId < right.userId ? -1 : 1,
          )

        // One balance per account, locked once and adjusted in memory: a burst
        // for the same user must not re-lock for every event.
        const balances = new Map()

        // Books one event against the current balance and stamps the row
        // complete. Takes the account balance lock, so concurrent batches
        // for one user serialize here instead of deadlocking.
        async function settle(usageId, userId, event) {
          let balance = balances.get(userId)
          if (balance === undefined) {
            const balanceRow = await client.query('select balance_cents from users where id = $1 for update', [userId])
            balance = Number(balanceRow.rows[0].balance_cents)
          }
          // Never overdraw on usage: book what is there, expose the rest.
          const billed = Math.min(event.amountCents, Math.max(balance, 0))
          const unbilled = event.amountCents - billed
          balances.set(userId, balance - billed)

          let ledgerId = null
          if (billed > 0) {
            const ledger = await client.query(
              `insert into credit_ledger (user_id, delta_cents, reason, note)
               values ($1, $2, 'usage', $3)
               returning id`,
              [userId, -billed, `usage ${event.model ?? ''} ${event.requestId}`.trim()],
            )
            ledgerId = ledger.rows[0].id
          }
          await client.query(
            `update usage_events
                set billed_cents = $2, unbilled_cents = $3, ledger_id = $4, processed_at = now()
              where id = $1`,
            [usageId, billed, unbilled, ledgerId],
          )
          billedCents += billed
          unbilledCents += unbilled
          return { billed, unbilled }
        }

        for (const { event, userId } of ordered) {
          // Start fully unbilled: the split invariant (billed + unbilled =
          // amount) holds before and after the ledger booking below.
          const inserted = await client.query(
            `insert into usage_events
               (gateway, request_id, user_id, model, input_tokens, output_tokens,
                amount_cents, billed_cents, unbilled_cents)
             values ($1, $2, $3, $4, $5, $6, $7, 0, $7)
             on conflict (request_id) do nothing
             returning id`,
            [
              gateway,
              event.requestId,
              userId,
              event.model ?? null,
              event.inputTokens ?? null,
              event.outputTokens ?? null,
              event.amountCents,
            ],
          )
          if (inserted.rows.length) {
            accepted += 1
            await settle(inserted.rows[0].id, userId, event)
            continue
          }
          // A replay books nothing: same content is a harmless redelivery,
          // a different amount is a gateway bug (first write wins). The
          // unique index already serializes concurrent inserts of one id,
          // so this read needs no row lock.
          const existing = await client.query(
            `select amount_cents from usage_events where request_id = $1`,
            [event.requestId],
          )
          // Unreachable in practice: the skipped insert implies a committed
          // row with this request_id (nothing ever deletes usage_events), so
          // the select always finds it. If it ever did not, the access below
          // throws, the transaction rolls back, and no money moves.
          const row = existing.rows[0]
          // Same id, different money is a gateway bug, not a retry: keep the
          // first write so the retry can neither double-bill nor silently
          // reprice, but make it visible.
          if (Number(row.amount_cents) !== event.amountCents) {
            conflicts += 1
            continue
          }
          duplicates += 1
        }

        // healed stays 0 and is kept only for the gateway contract: the heal
        // path was removed (unreachable inside one transaction, and rebooking
        // a stamp-less row could double-charge after a version skew).
        return { accepted, duplicates, conflicts, healed: 0, billedCents, unbilledCents }
      })
    },

    async getBalance({ email, userId }) {
      const result = userId
        ? await pool.query('select id, email, balance_cents from users where id = $1', [userId])
        : await pool.query('select id, email, balance_cents from users where lower(email) = lower($1)', [email])
      if (!result.rows.length) return null
      const row = result.rows[0]
      return { userId: row.id, email: row.email, balanceCents: Number(row.balance_cents) }
    },

    async applyEvent({ provider, eventId, eventType, orderId, kind, payload, crypto, providerPaymentId, disputeFeeCents }) {
      // A signed payload can still contain a foreign or malformed order id;
      // never let that turn into a 500 (the uuid column would reject it).
      const orderRef = typeof orderId === 'string' && UUID_PATTERN.test(orderId) ? orderId : null
      return transaction(async (client) => {
        const inserted = await client.query(
          `insert into payment_events (provider, event_id, event_type, order_id, payload)
           values ($1, $2, $3, $4, $5::jsonb)
           on conflict (provider, event_id) do nothing
           returning id`,
          [provider, eventId, eventType, orderRef, JSON.stringify(payload)],
        )
        if (!inserted.rows.length) return { result: 'duplicate' }
        if (!orderRef) return { result: 'no_order' }

        const found = await client.query(
          `select id, user_id, provider, status, amount_cents, credited_cents
             from orders where id = $1 for update`,
          [orderRef],
        )
        if (!found.rows.length) return { result: 'order_not_found' }
        const order = found.rows[0]
        if (order.provider !== provider) return { result: 'provider_mismatch' }
        if (kind === 'paid') {
          // A retried paid event must not resurrect an order that was already
          // credited or reversed: the old ON CONFLICT path still fired the
          // ledger trigger, which credited money without a ledger row and
          // flipped a refunded order back to paid.
          if (order.status === 'paid' || order.status === 'refunded' || Number(order.credited_cents) > 0) {
            return {
              result: order.status === 'paid' ? 'already_paid' : 'already_credited',
              status: order.status,
            }
          }
          await client.query(
            `update orders
                set status = 'paid',
                    paid_at = now(),
                    credited_cents = amount_cents,
                    crypto_asset = coalesce($2, crypto_asset),
                    crypto_amount = coalesce($3::numeric, crypto_amount),
                    crypto_txid = coalesce($4, crypto_txid),
                    provider_payment_id = coalesce($5, provider_payment_id)
              where id = $1`,
            [order.id, crypto?.asset ?? null, crypto?.amount ?? null, crypto?.txid ?? null, providerPaymentId ?? null],
          )
          // `where not exists` instead of ON CONFLICT: the ledger trigger books
          // the money before a conflict is detected, so a skipped insert must
          // never reach it at all.
          await client.query(
            `insert into credit_ledger (user_id, order_id, delta_cents, reason, note)
             select $1, $2, $3, 'topup', $4
              where not exists (
                select 1 from credit_ledger where order_id = $2 and reason = 'topup'
              )`,
            [order.user_id, order.id, order.amount_cents, `${provider} order ${order.id}`],
          )
          // A refund that arrived before this event is booked in the same
          // transaction, so the wallet never shows credit that was returned.
          const deferredApplied = await applyDeferredRefunds(client, {
            provider,
            orderId: order.id,
            providerPaymentId: providerPaymentId ?? null,
            disputeFeeCents,
          })
          const balance = await client.query('select balance_cents from users where id = $1', [order.user_id])
          return {
            result: 'paid',
            balanceCents: Number(balance.rows[0].balance_cents),
            deferredRefunds: deferredApplied,
          }
        }

        if (kind === 'expired' || kind === 'failed') {
          const updated = await client.query(
            `update orders set status = $2 where id = $1 and status = 'pending' returning status`,
            [order.id, kind],
          )
          return { result: updated.rows.length ? kind : 'unchanged' }
        }

        return { result: kind }
      })
    },

    // Refunds and chargebacks both reverse already-credited money. Stripe sends
    // the cumulative amount per charge, so only the delta becomes a ledger row:
    // partial refunds book one entry each, replays book none.
    async applyRefund({ provider, eventId, eventType, orderId, providerPaymentId, refundTotalCents, kind, payload, disputeFeeCents }) {
      return transaction(async (client) => {
        let order = null
        if (typeof orderId === 'string' && UUID_PATTERN.test(orderId)) {
          const byId = await client.query(
            `select id, user_id, provider, status, amount_cents, credited_cents, refunded_cents
               from orders where id = $1 for update`,
            [orderId],
          )
          order = byId.rows[0] || null
        }
        if (!order && providerPaymentId) {
          // Charge and dispute events carry the PaymentIntent, not our order id.
          const byPayment = await client.query(
            `select id, user_id, provider, status, amount_cents, credited_cents, refunded_cents
               from orders where provider = $1 and provider_payment_id = $2 for update`,
            [provider, providerPaymentId],
          )
          order = byPayment.rows[0] || null
        }

        const event = await client.query(
          `insert into payment_events (provider, event_id, event_type, order_id, payload)
           values ($1, $2, $3, $4, $5::jsonb)
           on conflict (provider, event_id) do nothing
           returning id`,
          [provider, eventId, eventType, order?.id ?? null, JSON.stringify(payload)],
        )
        if (!event.rows.length) return { result: 'duplicate' }
        if (order && order.provider !== provider) return { result: 'provider_mismatch' }

        // A refund can beat the paid event (provider ordering, webhook retries).
        // Nothing is credited yet, so keep the event and apply it when the money
        // lands instead of answering order_not_found and losing it.
        if (!order || Number(order.credited_cents) <= 0) {
          return deferRefund(client, {
            provider,
            eventId,
            eventType,
            kind,
            orderId: order?.id ?? null,
            providerPaymentId,
            refundTotalCents,
            payload,
          })
        }

        const outcome = await bookRefund(client, order.id, {
          kind,
          refundTotalCents,
          note: `${provider} ${eventId}`,
          provider,
          disputeFeeCents,
        })
        if (!['refund', 'chargeback', 'reinstated'].includes(outcome.result)) return outcome
        const balance = await client.query('select balance_cents from users where id = $1', [order.user_id])
        return { ...outcome, balanceCents: Number(balance.rows[0].balance_cents) }
      })
    },
  }
}
