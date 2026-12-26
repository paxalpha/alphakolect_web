-- P10: where businesses pay AlphaKolect by transfer. Words shown to them and nothing more: no provider, no key. Every
-- version proposed is kept. What is shown is the last one a second person confirmed, unless it has been hidden since.
-- Forward-only.

-- One row, held by every change, and whether the account is hidden.
CREATE TABLE billing.payment_account (
  id         smallint NOT NULL DEFAULT 1,
  hidden     boolean NOT NULL DEFAULT false,
  updated_at timestamptz(6),
  CONSTRAINT payment_account_pkey PRIMARY KEY (id),
  CONSTRAINT payment_account_single CHECK (id = 1)
);
INSERT INTO billing.payment_account (id) VALUES (1);
REVOKE ALL ON billing.payment_account FROM alphakolect_app;
GRANT SELECT ON billing.payment_account TO alphakolect_readonly;

CREATE TABLE billing.payment_account_changes (
  id                       uuid NOT NULL DEFAULT util.uuid_v7(),
  account_name             text NOT NULL,
  bank_name                text NOT NULL,
  account_number           text NOT NULL,
  instructions             text NOT NULL DEFAULT '',
  status                   text NOT NULL DEFAULT 'proposed',
  proposed_by_identity_id  uuid NOT NULL,
  proposed_at              timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_by_identity_id uuid,
  confirmed_at             timestamptz(6),
  CONSTRAINT payment_account_changes_pkey PRIMARY KEY (id),
  CONSTRAINT payment_account_changes_name_valid CHECK (char_length(account_name) BETWEEN 1 AND 100),
  CONSTRAINT payment_account_changes_bank_valid CHECK (char_length(bank_name) BETWEEN 1 AND 100),
  CONSTRAINT payment_account_changes_number_valid CHECK (account_number ~ '^[0-9]{10}$'),
  CONSTRAINT payment_account_changes_instructions_valid CHECK (char_length(instructions) <= 500),
  CONSTRAINT payment_account_changes_status_valid CHECK (
    status IN ('proposed', 'confirmed', 'replaced', 'withdrawn')),
  CONSTRAINT payment_account_changes_confirmed_whole CHECK (
    (status = 'confirmed') = (confirmed_by_identity_id IS NOT NULL AND confirmed_at IS NOT NULL)),
  -- whoever proposed it never confirms it
  CONSTRAINT payment_account_changes_two_people CHECK (
    confirmed_by_identity_id IS DISTINCT FROM proposed_by_identity_id)
);
-- one proposal waits at a time
CREATE UNIQUE INDEX payment_account_changes_waiting_key ON billing.payment_account_changes (status)
  WHERE status = 'proposed';

-- Nothing is deleted, the words never change, and only a waiting proposal moves on.
CREATE FUNCTION billing.protect_account_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'billing: account details are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'proposed'
     OR (NEW.id, NEW.account_name, NEW.bank_name, NEW.account_number, NEW.instructions, NEW.proposed_by_identity_id,
         NEW.proposed_at)
        IS DISTINCT FROM
        (OLD.id, OLD.account_name, OLD.bank_name, OLD.account_number, OLD.instructions, OLD.proposed_by_identity_id,
         OLD.proposed_at) THEN
    RAISE EXCEPTION 'billing: account details are never overwritten' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION billing.protect_account_change() FROM PUBLIC;
CREATE TRIGGER payment_account_changes_protect BEFORE UPDATE OR DELETE ON billing.payment_account_changes
  FOR EACH ROW EXECUTE FUNCTION billing.protect_account_change();
REVOKE ALL ON billing.payment_account_changes FROM alphakolect_app;
GRANT SELECT ON billing.payment_account_changes TO alphakolect_readonly;
