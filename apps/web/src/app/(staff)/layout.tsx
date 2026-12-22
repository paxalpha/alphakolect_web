'use client';

import { SignedIn } from '../../session/signed-in';
import { visit } from '../../ui/visit';

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return <SignedIn go={visit}>{children}</SignedIn>;
}
