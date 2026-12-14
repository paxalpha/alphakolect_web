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
import { PACKAGE_KIND, packageFee } from './package-terms';

export function Packages() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.packages.manage');
  const packages = usePackages();
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<string>();
  const mutation = useMutation({
    mutationFn: (body: Schemas['CreatePackageRequest']) =>
      unwrap(api().POST('/v1/merchant/packages', { body })),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['packages'] }),
  });

  async function create(body: Schemas['CreatePackageRequest']) {
    setNotice(undefined);
    try {
      const result = await mutation.mutateAsync(body);
      setNotice(`Package ${result.name} added. Customers can be put on it now.`);
      setVersion((current) => current + 1);
    } catch {
      // The form keeps the submitted values and shows the API's refusal.
    }
  }

  return (
    <>
      {packages.isPending ? (
        <Loading what="savings packages" />
      ) : packages.isError ? (
        <Failure error={packages.error} retry={() => void packages.refetch()} />
      ) : packages.data.items.length === 0 ? (
        <Empty>No savings packages yet.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Amount</th>
                <th>Fee</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {packages.data.items.map((item) => (
                <tr key={item.packageId}>
                  <td>{item.name}</td>
                  <td>
                    {formatMoney(item.amount)} ({PACKAGE_KIND[item.kind]})
                  </td>
                  <td>{packageFee(item)}</td>
                  <td>{item.status === 'active' ? 'Active' : 'Archived'}</td>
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
        <PackageCreate
          key={version}
          ready={ready}
          busy={mutation.isPending}
          onCreate={(body) => void create(body)}
          onCancel={() => undefined}
        />
      ) : null}
    </>
  );
}
