'use client';

import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { AppQueryClient } from '../api/query-client';

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new AppQueryClient({
        // No silent retries: the session layer repeats what is safe, and everything else is shown.
        defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
