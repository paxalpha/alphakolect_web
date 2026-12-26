-- P10 slice 3 (review 73.3 and 73.4): the restriction ships switched off. A business restricted by mistake could only
-- be let back in by recording a payment that never happened; the change that brings invoice cancellation and the
-- warning rule switches it on. Disabled, the scheduler neither claims the task nor runs it. Forward-only.

UPDATE jobs.task_catalog SET enabled = false WHERE task = 'billing.restrict_overdue';
