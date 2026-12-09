-- PILOT ONLY. Read SECOND_FACTOR_RESET.md first. Run by the platform operator with a second person present, after the
-- account holder's identity has been checked outside the system. It removes the second factor and the recovery codes,
-- ends every session of the account and writes the audit event, in one transaction.
\set ON_ERROR_STOP on
BEGIN;
SELECT identity.reset_second_factor(:'email', :'operator', :'second_person', :'reason') AS reset_identity_id;
COMMIT;
