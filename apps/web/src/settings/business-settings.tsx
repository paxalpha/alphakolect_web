'use client';

import { useQuery } from '@tanstack/react-query';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';

const profileKey = (merchantId: string) => ['merchant-profile', merchantId] as const;

export function BusinessSettings() {
  const { merchant } = useMembership();
  const mayRead = useCan('merchant.profile.read');
  const profile = useQuery({
    queryKey: profileKey(merchant.merchantId),
    queryFn: () => unwrap(api().GET('/v1/merchant/profile')),
    enabled: mayRead,
  });

  return (
    <>
      <h1>Business settings</h1>
      {mayRead ? (
        <section aria-label="Business profile">
          <h2>Business profile</h2>
          {profile.isPending ? (
            <Loading what="the business profile" />
          ) : profile.isError ? (
            <Failure error={profile.error} retry={() => void profile.refetch()} />
          ) : (
            <ProfileDetails profile={profile.data} />
          )}
        </section>
      ) : (
        <p role="alert">Your account is not allowed to access business settings.</p>
      )}
    </>
  );
}

function ProfileDetails({ profile }: { profile: Schemas['MerchantProfile'] }) {
  return (
    <dl>
      <dt>Business name</dt>
      <dd>{profile.name}</dd>
      <dt>Status</dt>
      <dd>{profile.status === 'active' ? 'Active' : 'Deactivated'}</dd>
    </dl>
  );
}
