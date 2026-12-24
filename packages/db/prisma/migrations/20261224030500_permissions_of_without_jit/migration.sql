-- identity.permissions_of runs on every authenticated request (identity.session_authority) and again in every
-- command's authority check. Its estimated cost grows with the permission catalogue, and with 40 permissions it crossed
-- PostgreSQL's just-in-time compile threshold: each call then spent 120 to 160 ms compiling a query that reads a few
-- dozen rows. CI showed it as browser pages left loading and a concurrency suite that ran out of time. Compilation is
-- turned off for this one function; its result and its privileges are unchanged. Forward-only.

ALTER FUNCTION identity.permissions_of(text, text, text, uuid, uuid, uuid) SET jit = off;
