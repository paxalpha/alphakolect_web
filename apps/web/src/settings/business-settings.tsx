'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { MEMBERSHIP_QUERY_KEY, useCan, useMembership } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

const profileKey = (merchantId: string) => ['merchant-profile', merchantId] as const;

const PROFILE_STATUS = {
  pending_verification: 'Pending verification',
  active: 'Active',
  deactivated: 'Deactivated',
} as const satisfies Record<Schemas['MerchantProfile']['status'], string>;

export function BusinessSettings() {
  const { merchant } = useMembership();
  const mayRead = useCan('merchant.profile.read');
  const mayRename = useCan('merchant.profile.update');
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
      ) : null}
      {mayRename ? <RenameBusiness merchant={merchant} mayRead={mayRead} /> : null}
      {!mayRead && !mayRename ? (
        <p role="alert">Your account is not allowed to access business settings.</p>
      ) : null}
    </>
  );
}

function ProfileDetails({ profile }: { profile: Schemas['MerchantProfile'] }) {
  return (
    <dl>
      <dt>Business name</dt>
      <dd>{profile.name}</dd>
      <dt>Status</dt>
      <dd>{PROFILE_STATUS[profile.status]}</dd>
    </dl>
  );
}

function RenameBusiness({ merchant, mayRead }: { merchant: Schemas['MerchantProfile']; mayRead: boolean }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const [name, setName] = useState(merchant.name);
  const [invalid, setInvalid] = useState(false);
  const rename = useMutation({
    mutationFn: (newName: string) => unwrap(api().PATCH('/v1/merchant/profile', { body: { name: newName } })),
    retry: false,
    onSuccess: async (profile) => {
      const key = profileKey(profile.merchantId);
      await Promise.all([
        cache.cancelQueries({ queryKey: MEMBERSHIP_QUERY_KEY, exact: true }),
        cache.cancelQueries({ queryKey: key, exact: true }),
      ]);
      if (mayRead) cache.setQueryData(key, profile);
      cache.setQueryData<Schemas['CurrentMembership']>(MEMBERSHIP_QUERY_KEY, (current) =>
        current?.merchant.merchantId === profile.merchantId ? { ...current, merchant: profile } : current,
      );
      setName(profile.name);
    },
  });

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rename.isPending) return;
    rename.reset();
    const trimmed = name.trim();
    const outOfRange = trimmed.length === 0 || trimmed.length > 120;
    setInvalid(outOfRange);
    if (!outOfRange) rename.mutate(trimmed);
  }

  const error = invalid
    ? 'Enter a business name of 1 to 120 characters.'
    : rename.isError
      ? changeFailure(rename.error)
      : undefined;

  return (
    <section aria-label="Rename business">
      <h2>Rename business</h2>
      <form method="post" onSubmit={save} noValidate>
        <label>
          New business name
          <input
            name="name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setInvalid(false);
              rename.reset();
            }}
            required
            maxLength={120}
            autoComplete="organization"
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? 'business-name-error' : undefined}
            disabled={rename.isPending}
          />
        </label>
        {error ? (
          <p className="state-error" id="business-name-error" role="alert">
            {error}
          </p>
        ) : null}
        {rename.isSuccess ? <p role="status">Business name saved.</p> : null}
        <button type="submit" disabled={!ready || rename.isPending}>
          {rename.isPending ? 'Saving…' : 'Save business name'}
        </button>
      </form>
    </section>
  );
}
