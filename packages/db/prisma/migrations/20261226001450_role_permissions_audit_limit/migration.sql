-- The activity record bounds the lists of a role's permissions before and after a change (20261014000500). The loan
-- permissions take the grantable ones past that bound of 32, at which an owner could not save a role holding them all:
-- the change could not be recorded, so it failed. permission-storage.test.ts compares the bound with the number of
-- grantable permissions. Forward-only.

UPDATE audit.event_catalog
   SET summary_allowlist = '{"before": {"type": "string_list", "maxItems": 64, "max": 100}, "after": {"type": "string_list", "maxItems": 64, "max": 100}}'
 WHERE identifier = 'merchant.role_permissions_set' AND outcome = 'success';
