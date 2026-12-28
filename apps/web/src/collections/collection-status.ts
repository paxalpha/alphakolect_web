import type { Schemas } from '../api/client';

export const COLLECTION_STATUS: Record<Schemas['CollectionStatus'], string> = {
  recorded: 'Awaiting approval',
  approved: 'Approved',
  cancelled: 'Cancelled',
};

/** An undone collection keeps its status in the records (approved); what people are shown is that it was undone. */
export const collectionStatus = (item: {
  status: Schemas['CollectionStatus'];
  reversedAt?: string | null;
}) => (item.reversedAt ? 'Undone' : COLLECTION_STATUS[item.status]);
