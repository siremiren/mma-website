BEGIN;
CREATE TABLE IF NOT EXISTS bb_enrolments (
  id uuid PRIMARY KEY,
  token_hash text UNIQUE NOT NULL,
  email text NOT NULL,
  route text NOT NULL CHECK (route IN ('intro-full', 'intro-deposit', 'standard-full', 'standard-first')),
  state text NOT NULL DEFAULT 'invited' CHECK (state IN ('invited', 'creating', 'open', 'paid', 'expired', 'review', 'released')),
  checkout_request jsonb,
  session_id text UNIQUE,
  payment_intent text UNIQUE,
  customer_id text,
  payment_event text,
  paid_at timestamptz,
  invoice_started_at timestamptz,
  invoice_id text UNIQUE,
  invoice_item_id text UNIQUE,
  sweep_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bb_one_active_enrolment_per_email
  ON bb_enrolments (email) WHERE state NOT IN ('expired', 'released');
CREATE TABLE IF NOT EXISTS bb_acceptances (
  enrolment_id uuid PRIMARY KEY REFERENCES bb_enrolments(id),
  accepted_at timestamptz NOT NULL,
  participant_name text NOT NULL,
  email text NOT NULL,
  agreement_version text NOT NULL,
  agreement_url text NOT NULL,
  agreement_sha256 text NOT NULL,
  declaration text NOT NULL,
  offer jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS bb_payment_exceptions (
  event_id text PRIMARY KEY,
  session_id text NOT NULL,
  payment_intent text,
  reason text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
