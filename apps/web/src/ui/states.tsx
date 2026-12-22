import { ApiError } from '../api/errors';
import { refusalMessage } from '../api/messages';

// The three states every screen shows besides its data.

export function Loading({ what }: { what: string }) {
  return (
    <p className="state" role="status">
      Loading {what}…
    </p>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="state">{children}</p>;
}

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const requestId = error instanceof ApiError ? error.requestId : undefined;
  return (
    <div className="state state-error" role="alert">
      <p>{refusalMessage(error)}</p>
      {requestId ? <p className="reference">Reference: {requestId}</p> : null}
      {error instanceof ApiError && error.status === 401 ? <a href="/login">Sign in</a> : null}
      {retry ? (
        <button type="button" onClick={retry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}
