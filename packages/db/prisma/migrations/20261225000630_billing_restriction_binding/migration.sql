-- P10 slice 3 (review 73.2): which commands a restriction binds, written where the restriction is made and read.
-- Comments only: no function, table or grant changes.

COMMENT ON FUNCTION billing.is_restricted(uuid) IS
  'Whether the business is restricted now. A restriction binds every command whose authority check comes after the restriction commits; a command already past its check may finish. Callers ask once, at their check, and take no lock for it.';

COMMENT ON FUNCTION billing.restrict_overdue(integer) IS
  'Restricts businesses with an unpaid invoice past its last day. It binds every command whose authority check comes after it commits; a command already past its check may finish. It takes no lock a command waits for.';
