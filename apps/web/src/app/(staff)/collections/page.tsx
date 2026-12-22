import { CollectionList } from '../../../collections/collection-list';

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ remittanceId?: string | string[] }>;
}) {
  const { remittanceId } = await searchParams;
  return (
    <>
      <h1>Collections</h1>
      <p>
        Agents can <a href="/agent">record a collection in the agent workspace</a>.
      </p>
      <CollectionList remittanceId={typeof remittanceId === 'string' ? remittanceId : undefined} />
    </>
  );
}
