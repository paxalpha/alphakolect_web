// The API's error envelope, { error: { code, message, details?, requestId } }. Screens decide on the code and the
// status, never on the message text; an unknown shape is still shown safely.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | undefined,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function toApiError(body: unknown, status: number): ApiError {
  const error =
    typeof body === 'object' && body !== null && 'error' in body
      ? (body as { error: unknown }).error
      : undefined;
  const field = (name: string): string | undefined => {
    const value =
      typeof error === 'object' && error !== null ? (error as Record<string, unknown>)[name] : undefined;
    return typeof value === 'string' ? value : undefined;
  };
  return new ApiError(
    status,
    field('code') ?? 'UNKNOWN',
    field('message') ?? 'The request could not be completed.',
    field('requestId'),
  );
}

/** A failure that says nothing about what the person may do: no answer, too many requests, or a server fault. */
export const passing = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

type Result<T> = { data?: T; error?: unknown; response: Response };

/** The data of a successful call; anything else throws an ApiError. */
export async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await call;
  } catch {
    throw new ApiError(
      0,
      'NETWORK',
      'AlphaKolect could not be reached. Check your connection and try again.',
      undefined,
    );
  }
  if (!result.response.ok) throw toApiError(result.error, result.response.status);
  return result.data as T;
}
