'use client';

import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

type Staff = Schemas['PlatformStaffMember'];
type Option = Schemas['PlatformStaffPermissionCatalogue']['items'][number];

export function StaffPermissions({ staff, refresh }: { staff: Staff; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  return (
    <div>
      {notice ? <p role="status">{notice}</p> : null}
      {open ? (
        <Editor
          staff={staff}
          refresh={refresh}
          close={(message) => {
            setOpen(false);
            setNotice(message ?? '');
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setNotice('');
            setOpen(true);
          }}
        >
          Edit permissions
        </button>
      )}
    </div>
  );
}

function Editor({
  staff,
  refresh,
  close,
}: {
  staff: Staff;
  refresh: () => Promise<void>;
  close: (message?: string) => void;
}) {
  const ready = useHydrated();
  const pending = useRef(false);
  const [expected] = useState(() => [...staff.permissions]);
  const [selected, setSelected] = useState(() => new Set(expected));
  const [confirmed, setConfirmed] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [issue, setIssue] = useState('');
  const catalogue = useQuery({
    queryKey: ['platform-staff-permission-catalogue'],
    queryFn: () => unwrap(api().GET('/v1/platform/staff/permission-catalogue')),
    staleTime: 0,
  });
  const options = catalogue.data?.items ?? [];
  const visible = new Set(options.map((item) => item.identifier));
  const original = expected.filter((id) => visible.has(id));
  const retained = expected.filter((id) => !visible.has(id));
  const next = options.filter((item) => selected.has(item.identifier)).map((item) => item.identifier);
  const added = next.filter((id) => !original.includes(id));
  const removed = original.filter((id) => !selected.has(id));

  async function refreshAndClose(message: string) {
    try {
      await refresh();
      close(message);
    } catch {
      setIssue('The latest grants could not be loaded. Refresh before editing again.');
      setStale(true);
    }
  }

  async function save(permissions: string[]) {
    if (!ready || pending.current || stale) return;
    pending.current = true;
    setBusy(true);
    setIssue('');
    try {
      await unwrap(
        api().PUT('/v1/platform/staff/{platformMembershipId}/permissions/editor', {
          params: { path: { platformMembershipId: staff.platformMembershipId } },
          body: { permissions, expectedPermissions: expected },
        }),
      );
      await refreshAndClose('Permissions updated.');
    } catch (error) {
      setConfirmed(undefined);
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.status === 409) {
        setStale(true);
        setIssue('The reviewed grants may be out of date. Refresh before editing again.');
        await refreshAndClose('Current permissions loaded. Review them before making another change.');
      } else {
        setIssue(changeFailure(error));
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function choices(label: string, items: Option[]) {
    return items.length ? (
      <fieldset disabled={!ready || busy || !!confirmed || stale}>
        <legend>{label}</legend>
        {items.map(({ identifier, description }) => (
          <label key={identifier}>
            <input
              type="checkbox"
              checked={selected.has(identifier)}
              onChange={(event) => {
                const updated = new Set(selected);
                if (event.target.checked) updated.add(identifier);
                else updated.delete(identifier);
                setSelected(updated);
              }}
            />
            {description} <small>{identifier}</small>
          </label>
        ))}
      </fieldset>
    ) : null;
  }

  return (
    <section aria-label={`Edit permissions for ${staff.email}`}>
      {catalogue.isPending ? (
        <Loading what="selectable permissions" />
      ) : catalogue.isError ? (
        <Failure error={catalogue.error} retry={() => void catalogue.refetch()} />
      ) : (
        <>
          {choices(
            'Businesses',
            options.filter((item) => item.identifier.startsWith('platform.merchants.')),
          )}
          {choices(
            'Audit and oversight',
            options.filter((item) => !item.identifier.startsWith('platform.merchants.')),
          )}
          {retained.length ? (
            <>
              <p>Existing grants kept unchanged</p>
              <ul>
                {retained.map((id) => (
                  <li key={id}>{id}</li>
                ))}
              </ul>
            </>
          ) : null}
          {confirmed && !stale ? (
            <>
              <p>Add: {added.join(', ') || 'None'}</p>
              <p>Remove: {removed.join(', ') || 'None'}</p>
              <button type="button" className="primary" disabled={busy} onClick={() => void save(confirmed)}>
                Confirm permission replacement
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmed(undefined)}>
                Back to selection
              </button>
            </>
          ) : !stale ? (
            <button
              type="button"
              className="primary"
              disabled={busy || catalogue.isFetching || !ready || (!added.length && !removed.length)}
              onClick={() => setConfirmed(next)}
            >
              Review permission changes
            </button>
          ) : null}
        </>
      )}
      {issue ? <p role="alert">{issue}</p> : null}
      {stale ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void refreshAndClose('Current permissions loaded.').finally(() => setBusy(false));
          }}
        >
          Refresh permissions
        </button>
      ) : null}
      <button type="button" disabled={busy} onClick={() => close()}>
        Close editor
      </button>
    </section>
  );
}
