import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';

export async function checkHandIn(intent: Schemas['CreateRemittanceRequest']) {
  const { agentMembershipId, collectionIds, cashMinor } = intent;
  const missing = new Set(collectionIds);
  const collections: Schemas['Collection'][] = [];
  let cursor: string | undefined;
  do {
    const page: Schemas['CollectionList'] = await unwrap(
      api().GET('/v1/merchant/collections', { params: { query: { agentMembershipId, cursor } } }),
    );
    for (const item of page.items) {
      if (missing.delete(item.collectionId)) collections.push(item);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor && missing.size);

  if (missing.size) return { outcome: 'unresolved' } as const;
  if (collections.every((item) => item.status === 'recorded' && !item.remittanceId))
    return { outcome: 'recorded' } as const;

  const remittanceId = collections[0]?.remittanceId;
  if (
    !remittanceId ||
    !collections.every((item) => item.status === 'approved' && item.remittanceId === remittanceId)
  )
    return { outcome: 'unresolved' } as const;

  cursor = undefined;
  do {
    const page: Schemas['RemittanceList'] = await unwrap(
      api().GET('/v1/merchant/remittances', { params: { query: { agentMembershipId, cursor } } }),
    );
    const match = page.items.find((item) => item.remittanceId === remittanceId);
    if (match) {
      if (match.collectionCount === collectionIds.length && match.cash.amountMinor === cashMinor)
        return { outcome: 'approved', remittance: match } as const;
      break;
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  return { outcome: 'unresolved' } as const;
}
