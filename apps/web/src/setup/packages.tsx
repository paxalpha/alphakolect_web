'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney } from '../money';
import { usePackages } from '../savings/enrolment';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { PackageCreate } from './package-create';
import { PackageEdit, type PackageEditAction } from './package-edit';
import { PACKAGE_KIND, packageFee } from './package-terms';

type Package = Schemas['SavingsPackage'];
type Change =
  { create: Schemas['CreatePackageRequest'] } | { id: string; patch: Schemas['UpdatePackageRequest'] };

export function Packages() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.packages.manage');
  const packages = usePackages();
  const [filter, setFilter] = useState<'all' | Package['status']>('all');
  const [editing, setEditing] = useState<{ item: Package; action: PackageEditAction | 'copy' }>();
  const [createVersion, setCreateVersion] = useState(0);
  const [notice, setNotice] = useState<string>();
  const mutation = useMutation({
    mutationFn: (change: Change) =>
      'create' in change
        ? unwrap(api().POST('/v1/merchant/packages', { body: change.create }))
        : unwrap(
            api().PATCH('/v1/merchant/packages/{packageId}', {
              params: { path: { packageId: change.id } },
              body: change.patch,
            }),
          ),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['packages'] }),
  });

  const items = (packages.data?.items ?? []).filter((item) => filter === 'all' || item.status === filter);
  const locked = !ready || mutation.isPending || !!editing;

  function open(item: Package, action: PackageEditAction | 'copy') {
    mutation.reset();
    setNotice(undefined);
    setEditing({ item, action });
  }

  function close() {
    mutation.reset();
    setEditing(undefined);
  }

  async function save(change: Change) {
    setNotice(undefined);
    try {
      const result = await mutation.mutateAsync(change);
      if ('create' in change) {
        setNotice(`Package ${result.name} added. Customers can be put on it now.`);
        setCreateVersion((version) => version + 1);
      } else {
        const verb = change.patch.name ? 'renamed' : result.status === 'archived' ? 'archived' : 'restored';
        setNotice(`Package ${result.name} ${verb}.`);
      }
      setEditing(undefined);
    } catch {
      // The form stays open with the server's refusal and the entered values.
    }
  }

  return (
    <>
      <label>
        Show savings packages
        <select
          value={filter}
          onChange={(event) => {
            const value = event.target.value;
            setFilter(value === 'active' || value === 'archived' ? value : 'all');
          }}
        >
          <option value="all">All packages</option>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </select>
      </label>
      {packages.isPending ? (
        <Loading what="savings packages" />
      ) : packages.isError ? (
        <Failure error={packages.error} retry={() => void packages.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{filter === 'all' ? 'No savings packages yet.' : `No ${filter} savings packages.`}</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Amount</th>
                <th>Fee</th>
                <th>Status</th>
                {mayManage ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.packageId}>
                  <td>{item.name}</td>
                  <td>
                    {formatMoney(item.amount)} ({PACKAGE_KIND[item.kind]})
                  </td>
                  <td>{packageFee(item)}</td>
                  <td>{item.status === 'active' ? 'Active' : 'Archived'}</td>
                  {mayManage ? (
                    <td>
                      <button type="button" disabled={locked} onClick={() => open(item, 'rename')}>
                        Rename
                      </button>{' '}
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => open(item, item.status === 'active' ? 'archive' : 'restore')}
                      >
                        {item.status === 'active' ? 'Archive' : 'Restore'}
                      </button>{' '}
                      <button type="button" disabled={locked} onClick={() => open(item, 'copy')}>
                        Create from package
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {notice ? <p role="status">{notice}</p> : null}
      {mutation.isError ? (
        <p className="state-error" role="alert">
          {changeFailure(mutation.error)}
        </p>
      ) : null}
      {mayManage ? (
        editing && editing.action !== 'copy' ? (
          <PackageEdit
            key={editing.item.packageId}
            item={editing.item}
            action={editing.action}
            busy={mutation.isPending}
            onSave={(patch) => void save({ id: editing.item.packageId, patch })}
            onCancel={close}
          />
        ) : (
          <PackageCreate
            key={editing?.item.packageId ?? createVersion}
            source={editing?.item}
            ready={ready}
            busy={mutation.isPending}
            onCreate={(create) => void save({ create })}
            onCancel={close}
          />
        )
      ) : null}
    </>
  );
}
