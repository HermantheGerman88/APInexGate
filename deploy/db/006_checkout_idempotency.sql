-- 006: idempotenter öffentlicher Checkout.
--
-- Ein Doppelklick oder ein Retry nach Timeout darf keine zweite Order und keine
-- zweite Provider-Rechnung erzeugen. Der Browser schickt dafür einen
-- `clientKey` (UUID pro Kaufversuch); die Unique-Constraint macht daraus genau
-- eine Order, auch wenn zwei Requests gleichzeitig eintreffen.
--
-- Ohne Schlüssel (alter Bundle-Stand, direkter API-Aufruf) greift zusätzlich die
-- Wiederverwendung einer offenen Pending-Order desselben Kontos und Betrags
-- innerhalb des Zeitfensters CHECKOUT_REUSE_SECONDS (Standard 900 = 15 Minuten).

alter table orders add column if not exists client_key text;

create unique index if not exists orders_client_key_key
  on orders (client_key)
  where client_key is not null;

-- Lookup für die Wiederverwendung ohne Client-Key: gleicher Provider, gleicher
-- Betrag, noch offen, neueste zuerst.
create index if not exists orders_pending_reuse_idx
  on orders (provider, amount_cents, created_at desc)
  where status = 'pending';

comment on column orders.client_key is
  'Idempotenzschlüssel des Kaufversuchs (Browser); genau eine Order pro Schlüssel';
