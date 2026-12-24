-- P10 slice 4 (review 73.3 and 73.4): the restriction is switched on. It shipped off until a business restricted by
-- mistake could be let back in by cancelling the invoice, and until nobody could be restricted without seven days'
-- notice. Both are now in place. Forward-only.

UPDATE jobs.task_catalog SET enabled = true WHERE task = 'billing.restrict_overdue';
