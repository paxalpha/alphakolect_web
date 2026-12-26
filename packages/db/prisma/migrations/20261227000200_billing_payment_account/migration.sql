-- P10: where businesses pay AlphaKolect by transfer. Words shown to them and nothing more: no provider, no key. One row,
-- empty until the team sets it; what it was before each change is in the activity record. Forward-only.

CREATE TABLE billing.payment_account (
  id             smallint NOT NULL DEFAULT 1,
  account_name   text,
  bank_name      text,
  account_number text,
  instructions   text NOT NULL DEFAULT '',
  updated_at     timestamptz(6),
  CONSTRAINT payment_account_pkey PRIMARY KEY (id),
  CONSTRAINT payment_account_single CHECK (id = 1),
  CONSTRAINT payment_account_whole CHECK (
    (account_name IS NULL) = (bank_name IS NULL) AND (account_name IS NULL) = (account_number IS NULL)),
  CONSTRAINT payment_account_name_valid CHECK (char_length(account_name) BETWEEN 1 AND 100),
  CONSTRAINT payment_account_bank_valid CHECK (char_length(bank_name) BETWEEN 1 AND 100),
  CONSTRAINT payment_account_number_valid CHECK (account_number ~ '^[0-9]{10}$'),
  CONSTRAINT payment_account_instructions_valid CHECK (char_length(instructions) <= 500)
);
INSERT INTO billing.payment_account (id) VALUES (1);
REVOKE ALL ON billing.payment_account FROM alphakolect_app;
GRANT SELECT ON billing.payment_account TO alphakolect_readonly;
