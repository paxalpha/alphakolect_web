# Platform permission catalogue and editor implementation directive

**Status:** Proposed scope for the next platform draft, referred to as #51 in the review. Open the implementation draft after approval of the catalogue and replacement contracts. GitHub assigns the PR number.

Use the exact staff lifecycle head `b752f3a14fc814283f91d58b0e1e7c260b33f8d7` from #50 as the review base. Its parent is #49 at `fab186e80321c563deb199113f921077a13f4549`, over the payments-disabled validation candidate `3bdabfa661bcc9ae6c562efe3aacc3a2c4206182`. Reconfirm the refs before branching.

## Contract and database

1. Confirm the active, grantable platform catalogue entries and descriptions. Add `GET /v1/platform/staff/permission-catalogue` with the platform cookie session and the same reserved `platform.staff.manage` authority used by existing staff operations. Require a current full super-administrator session in the database and at the API boundary. Keep role labels descriptive and grant no delegated authority.
2. Return a stable, identifier-sorted array of selectable `{ identifier, description }` entries. Use database catalogue metadata. Exclude inactive, merchant, reserved, super-administrator, wallet, and payment/provider capabilities. Keep the eligibility predicate shared with the scoped write. Use a narrow function and grants, with a pinned search path and a sensitive-read audit event. Refuse the read if the required success audit cannot be recorded.
3. Propose an additive editor-scoped variant of the existing permission replacement contract. Keep the existing full-replacement callers' contract intact. The editor variant accepts the selected identifiers and an expected current snapshot or equivalent revision. It validates and replaces the editable subset under the existing staff membership lock, preserving stored grants outside that subset. A stale snapshot returns a conflict with no change. Apply the mutation and required success audit atomically. Specify refusal audits and contract error codes before coding.
4. Confirm the grant inventory, lock-analysis classification, OpenAPI compatibility, and generated client in the backend slice. Keep direct table access unavailable to the application role.

## Console

Offer the editor to the authorized super-administrator for eligible staff. Group selectable grants by capability, display their descriptions, and show existing out-of-scope grants read-only. Present an explicit add/remove summary for confirmation. Refresh server state after success, a conflict, or an uncertain response. Require the administrator to recheck and confirm again before a new submission. Leave tenant ownership transfer, delegated management, payment grants and execution, and P11 outside the batch.

## Acceptance and evidence

- Verify API refusal for merchant sessions, enrollment-only sessions, ordinary platform staff, and self-elevation attempts. Verify the staff endpoints refuse attempts to manage a super-administrator membership.
- Verify the catalogue against the database. Refuse unknown, inactive, reserved, merchant and payment identifiers in the editor write. Prove existing out-of-scope grants are preserved by the database and concurrent stale writes leave one whole permission set.
- Verify grant replacement on the next authenticated request, audit success and refusal, and atomic rollback on a required audit failure. Cover confirmation, responsive layout, stale/uncertain refresh, and absence of editor controls without authority in Chromium.
- Commit contract, database, API, UI and verification changes in focused increments. Publish one draft. Record exact head, base, checkout and successful CI, all Chromium shards, and Operations in the P13 register. Keep the draft unmerged, the validation branch and `main` unchanged, and payments disabled.
