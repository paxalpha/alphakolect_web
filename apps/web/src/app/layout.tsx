import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = { title: 'AlphaKolect' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };
// Rendered per request, so each response carries its own script nonce (src/proxy.ts).
export const dynamic = 'force-dynamic';

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
