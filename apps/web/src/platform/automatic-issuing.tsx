'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { usePlatformPermission } from './platform-session';

// Whether the scheduler issues invoices as they fall due (P10). Off until the team switches it on.

export function AutomaticIssuing() {
  const mayChange = usePlatformPermission('platform.billing.manage');
  const change = useChange(['platform-automatic-issuing']);
  const query = useQuery({
    queryKey: ['platform-automatic-issuing'],
    queryFn: () => unwrap(api().GET('/v1/platform/billing/automatic-issuing')),
  });
  if (query.isPending) return <Loading what="automatic issuing" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const { enabled } = query.data;
  return (
    <>
      <p>
        Automatic issuing is {enabled ? 'on' : 'off'}. When it is on, an invoice is issued within an hour of
        falling due.
      </p>
      {mayChange ? (
        <button
          type="button"
          disabled={change.disabled}
          onClick={() =>
            void change.run(async () => {
              await unwrap(
                api().PUT('/v1/platform/billing/automatic-issuing', { body: { enabled: !enabled } }),
              );
              return enabled ? 'Automatic issuing was switched off.' : 'Automatic issuing was switched on.';
            })
          }
        >
          Turn automatic issuing {enabled ? 'off' : 'on'}
        </button>
      ) : null}
      {change.outcome}
    </>
  );
}
