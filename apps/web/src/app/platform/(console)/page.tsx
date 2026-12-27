'use client';

import { usePlatformPermission } from '../../../platform/platform-session';

export default function PlatformHome() {
  const sections = [
    {
      may: usePlatformPermission('platform.merchants.read'),
      name: 'Businesses',
      what: 'see the businesses and their members',
    },
    {
      may: usePlatformPermission('platform.support.read'),
      name: 'Support',
      what: 'answer tickets, and write announcements and FAQs',
    },
    {
      may: usePlatformPermission('platform.billing.read'),
      name: 'Billing',
      what: 'prices, subscriptions, invoices and payments',
    },
    {
      may: usePlatformPermission('platform.jobs.read'),
      name: 'Background work',
      what: 'what failed and what is scheduled',
    },
    {
      may: usePlatformPermission('platform.audit.read'),
      name: 'Platform audit',
      what: 'who did what',
    },
    {
      may: usePlatformPermission('platform.staff.manage'),
      name: 'Platform staff',
      what: 'the team and what each may do',
    },
  ].filter((section) => section.may);
  return (
    <>
      <h1>Platform administration</h1>
      {sections.length === 0 ? (
        <p>Your role has no permissions yet. Ask a platform super admin to grant what your work needs.</p>
      ) : (
        <ul aria-label="What you can do">
          {sections.map((section) => (
            <li key={section.name}>
              <strong>{section.name}</strong>: {section.what}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
