'use client';

import { useMembership } from '../../../session/signed-in';

export default function HomePage() {
  const membership = useMembership();
  return (
    <>
      <h1>{membership.merchant.name}</h1>
      <p>You are signed in to this business only.</p>
    </>
  );
}
