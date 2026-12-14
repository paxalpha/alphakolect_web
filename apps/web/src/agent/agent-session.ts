'use client';

import { useEffect, useMemo } from 'react';
import { ApiError } from '../api/errors';
import { agentApi } from './agent-client';

export const SESSION_ENDED = 'Your session has ended. Sign in again.';

export function useAgentClient(token: string) {
  return useMemo(() => agentApi(token), [token]);
}

export function useEndedBy(error: unknown, onEnded: (why: string) => void) {
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) onEnded(SESSION_ENDED);
  }, [error, onEnded]);
}
