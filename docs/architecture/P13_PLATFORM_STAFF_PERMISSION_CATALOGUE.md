# Proposed platform staff permission catalogue

The staff API reads assigned permissions and replaces a member's complete grant set. The database catalogue is authoritative for which platform permissions are active and grantable. The platform API currently has no catalogue read operation. The merchant permission catalogue serves merchant roles.

## Proposed contract for review

- `GET /v1/platform/staff/permission-catalogue`, with the platform cookie session and existing `platform.staff.manage` permission.
- Return `{ items: [{ identifier, description }] }`, sorted by identifier. Use the existing catalogue descriptions and include only active, grantable platform entries.
- Read through a narrowly granted database function that checks the caller's staff-management authority. Preserve the existing grant replacement operation and revalidate each identifier there.

The payments-disabled console would offer non-payment grant choices only. If the staff record already holds a grant outside the editor's choices, display it as read-only and preserve it in a replacement request. Keep reserved and super-administrator permissions out of the response and editor. Role labels continue to describe duties.

Acceptance should compare the response with the database catalogue, verify merchant and ordinary platform staff refusal, and cover permission replacement while retaining grants outside the editor's choices. The contract and editor are pending review. The current staff directory shows the assigned grant identifiers returned by the existing API.
