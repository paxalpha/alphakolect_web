import type { ReactNode } from 'react';
import { PlatformSession } from '../../../platform/platform-session';

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return <PlatformSession>{children}</PlatformSession>;
}
