'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCustomerChange } from './customer-change';

type Customer = Schemas['Customer'];
type Branch = Schemas['Branch'];

export function CustomerEdit({
  customer,
  branches,
  onClose,
}: {
  customer: Customer;
  branches: Branch[] | undefined;
  onClose: (notice?: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [original] = useState(customer);
  const change = useCustomerChange(customer.customerId);
  const [message, setMessage] = useState<string>();
  const activeBranches = branches?.filter((branch) => branch.status === 'active');
  const currentIsActive = activeBranches?.some((branch) => branch.branchId === original.branchId);

  useEffect(() => heading.current?.focus(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (change.isPending) return;
    setMessage(undefined);
    const fields = new FormData(event.currentTarget);
    const text = (field: string) => String(fields.get(field) ?? '').trim();
    const body: Schemas['UpdateCustomerRequest'] = {};
    const fullName = text('fullName');
    const phone = text('phone');
    if (!fullName || !phone) return setMessage('Enter the customer’s name and phone number.');
    if (fullName !== original.fullName) body.fullName = fullName;
    if (phone !== original.phone) body.phone = phone;
    for (const field of ['email', 'address', 'nickname'] as const) {
      const value = text(field) || null;
      if (value !== original[field]) body[field] = value;
    }
    const branchId = text('branchId');
    if (branchId && branchId !== original.branchId) body.branchId = branchId;
    if (Object.keys(body).length === 0) return setMessage('Change a field before saving.');

    try {
      await change.mutateAsync(() =>
        unwrap(
          api().PATCH('/v1/merchant/customers/{customerId}', {
            params: { path: { customerId: original.customerId } },
            body,
          }),
        ),
      );
      onClose('Customer details saved.');
    } catch (error) {
      setMessage(changeFailure(error));
    }
  }

  return (
    <section aria-label="Edit customer details">
      <h3 ref={heading} tabIndex={-1}>
        Edit customer details
      </h3>
      <form method="post" onSubmit={save}>
        <fieldset disabled={change.isPending}>
          <label>
            Full name
            <input name="fullName" defaultValue={original.fullName} maxLength={120} required />
          </label>
          <label>
            Phone
            <input name="phone" type="tel" defaultValue={original.phone ?? ''} maxLength={24} required />
          </label>
          <label>
            Email (optional)
            <input name="email" type="email" defaultValue={original.email ?? ''} maxLength={254} />
          </label>
          <label>
            Nickname (optional)
            <input name="nickname" defaultValue={original.nickname ?? ''} maxLength={60} />
          </label>
          <label>
            Address (optional)
            <input name="address" defaultValue={original.address ?? ''} maxLength={300} />
          </label>
          {activeBranches && activeBranches.length > 0 ? (
            <label>
              Branch
              <select name="branchId" defaultValue={original.branchId}>
                {currentIsActive ? null : <option value={original.branchId}>Keep current branch</option>}
                {activeBranches.map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </fieldset>
        {message ? (
          <p className="state-error" role="alert">
            {message}
          </p>
        ) : null}
        <button type="submit" disabled={change.isPending}>
          {change.isPending ? 'Saving…' : 'Save details'}
        </button>{' '}
        <button type="button" disabled={change.isPending} onClick={() => onClose()}>
          Cancel
        </button>
      </form>
    </section>
  );
}
