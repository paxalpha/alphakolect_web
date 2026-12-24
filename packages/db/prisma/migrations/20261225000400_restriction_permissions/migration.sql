-- P10 slice 3: what a restricted business may still do (BR-10.4; the lead's scope: it can always sign in, read its own
-- records, see what it owes, report a payment and contact support). Every other permission is withheld while it is
-- restricted. A permission added later is withheld until a migration says otherwise: the default refuses.
-- Forward-only.

ALTER TABLE identity.permission_catalog ADD COLUMN kept_when_restricted boolean NOT NULL DEFAULT false;
UPDATE identity.permission_catalog SET kept_when_restricted = true
 WHERE identifier IN (
   'merchant.profile.read', 'merchant.branches.read', 'merchant.roles.read', 'merchant.members.read',
   'merchant.invitations.read', 'merchant.audit.read', 'merchant.ledger.read', 'merchant.customers.read',
   'merchant.savings.read', 'merchant.loans.read', 'merchant.investments.read', 'merchant.wallet.read',
   'merchant.subscription.read', 'merchant.subscription.pay');
