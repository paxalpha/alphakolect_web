# Locked-out business user: resetting the second factor

**Status: pilot only.** An operator command replaces this manual procedure before wider rollout.

For an owner or staff member who has lost **both** the authenticator and every recovery code. Anyone who still has a recovery code uses it at the code screen instead; nothing here is needed. Platform accounts are not reset this way (the database refuses).

## Who

The **platform operator**, with a **second person** present. Both are named in the record and must be different people. The application cannot do this: it needs the operator's approved `DATABASE_MIGRATOR_URL`. Do not put credentials in command arguments, notes or the reason.

## Before running it

1. **Check the person's identity outside the system.** Not by replying to the email or message that asked: use a contact already on record (for example call the number held for the business), and for an owner confirm a detail only they would know. If in doubt, stop.
2. The second person reviews the check and agrees.
3. Open an incident or support reference. It goes in `reason` (200 characters at most; no personal details).
4. [ ] **Required: the account holder has reset their password** with the emailed link ("forgot password"), after the identity check. Do this every time: after the reset, until they enrol, the password alone is enough to enrol an authenticator. In a `psql` session on the same connection, with the address in lower case, confirm that a time after your check comes back:

   ```sql
   SELECT e.occurred_at FROM audit.audit_events e JOIN identity.identities i ON i.id = e.actor_identity_id
    WHERE i.email = 'owner@example.test' AND e.action = 'auth.password_reset' AND e.outcome = 'success'
    ORDER BY e.occurred_at DESC LIMIT 1;
   ```

   No row, or an older time: **do not run the script**. If they cannot receive the email, stop and escalate.

## Run

From the repository root, with `psql`:

```powershell
psql $env:DATABASE_MIGRATOR_URL -v email="owner@example.test" -v operator="Operator Name" -v second_person="Second Name" -v reason="SUPPORT-123 identity checked by phone" -f docs/operations/second-factor-reset.sql
```

It prints one row, `reset_identity_id`. Any error means **nothing changed**: the script is one transaction and stops at the first error.

| Error | Meaning |
|---|---|
| name the operator and a second, different person | a name is missing or both are the same |
| give the reason or incident reference | empty reason |
| no account with that email | check the address |
| a platform account is not reset here | not a business account |
| this account belongs to no business | not a business user |
| this account has no second factor to reset | nothing to do; the person can already enrol |

## After

1. Tell the person to sign in with their new password. An owner or administrator is made to enrol a new authenticator and receives new recovery codes. Other staff sign in with the password and may enrol again.
2. **Send a notice to the account's email on record** (the address the script was run with, not one given in the request). A manual email is enough for the pilot:

   > Subject: Your second sign-in step was reset
   >
   > The second sign-in step on your Alphakolect account was reset on [date and time, with time zone] by the platform operator. You have been signed out everywhere. If you did not ask for this, contact us at once.

3. Confirm they are in. Record the output, the time, both names and when the notice was sent in the support record.

The event is `platform.second_factor_reset`, with the account as its target. It is a platform-level record: it does not appear in the business's own activity record.
