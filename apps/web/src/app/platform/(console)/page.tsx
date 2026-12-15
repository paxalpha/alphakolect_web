'use client';

import { usePlatformPermission } from '../../../platform/platform-session';

export default function PlatformHome() {
  const merchants = usePlatformPermission('platform.merchants.read');
  const audit = usePlatformPermission('platform.audit.read');
  const staff = usePlatformPermission('platform.staff.manage');
  return (
    <>
      <h1>Platform administration</h1>
      {!merchants && !audit && !staff ? (
        <p>Your role has no platform administration read permissions.</p>
      ) : null}
    </>
  );
}
