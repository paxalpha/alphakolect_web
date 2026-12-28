'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan, useMembership } from '../session/signed-in';
import { useHydrated } from '../ui/use-hydrated';
import { useCustomerChange } from './customer-change';

type Action = 'deactivate' | 'reactivate' | 'anonymise';

const WORDS = {
  deactivate: {
    title: 'Deactivate customer',
    explanation:
      'The customer will lose sign-in access and new activity cannot be recorded while they are deactivated. Their existing records stay available.',
    confirm: 'Confirm deactivation',
    done: 'Customer deactivated.',
  },
  reactivate: {
    title: 'Reactivate customer',
    explanation: 'The customer can use the business’s services again.',
    confirm: 'Confirm reactivation',
    done: 'Customer reactivated.',
  },
  anonymise: {
    title: 'Remove personal details',
    explanation:
      'This permanently removes the customer’s name, contact details and app access. Their financial records stay available. The API checks for an outstanding balance before removing details.',
    confirm: 'Permanently remove details',
    done: 'Personal details removed.',
  },
} as const;

export function CustomerLifecycle({ customer }: { customer: Schemas['Customer'] }) {
  const ready = useHydrated();
  const owner = useMembership().kind === 'owner';
  const mayManage = useCan('merchant.customers.manage');
  const mayRemove = useCan('merchant.customers.anonymise') && owner;
  const change = useCustomerChange(customer.customerId);
  const heading = useRef<HTMLHeadingElement>(null);
  const confirmationHeading = useRef<HTMLHeadingElement>(null);
  const [action, setAction] = useState<Action>();
  const [acknowledgment, setAcknowledgment] = useState('');
  const [notice, setNotice] = useState<string>();
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (action) confirmationHeading.current?.focus();
  }, [action]);

  const available = (candidate: Action) => {
    if (customer.status === 'anonymised') return false;
    if (candidate === 'anonymise') return mayRemove;
    return (
      mayManage &&
      (candidate === 'deactivate' ? customer.status === 'active' : customer.status === 'deactivated')
    );
  };

  function choose(next: Action) {
    setAction(next);
    setAcknowledgment('');
    setNotice(undefined);
    setMessage(undefined);
  }

  function close() {
    setAction(undefined);
    setMessage(undefined);
    heading.current?.focus();
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !action ||
      !available(action) ||
      change.isPending ||
      (action === 'anonymise' && acknowledgment !== 'REMOVE')
    )
      return;
    setMessage(undefined);
    const params = { path: { customerId: customer.customerId } };
    try {
      await change.mutateAsync(async () => {
        if (action === 'deactivate')
          return unwrap(api().POST('/v1/merchant/customers/{customerId}/deactivate', { params }));
        if (action === 'reactivate')
          return unwrap(api().POST('/v1/merchant/customers/{customerId}/reactivate', { params }));
        return unwrap(api().POST('/v1/merchant/customers/{customerId}/anonymisation', { params }));
      });
      setNotice(WORDS[action].done);
      close();
    } catch (error) {
      setMessage(changeFailure(error));
    }
  }

  if (!mayManage && !mayRemove) return null;
  if (customer.status === 'anonymised' && !notice && !message) return null;

  return (
    <section className="lifecycle" aria-labelledby="customer-lifecycle-heading">
      <h2 id="customer-lifecycle-heading" ref={heading} tabIndex={-1}>
        Customer lifecycle
      </h2>
      {notice ? <p role="status">{notice}</p> : null}
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      {action ? (
        <form method="post" onSubmit={confirm} aria-labelledby="customer-action-heading">
          <h3 id="customer-action-heading" ref={confirmationHeading} tabIndex={-1}>
            {WORDS[action].title}
          </h3>
          <p>{WORDS[action].explanation}</p>
          {action === 'anonymise' ? (
            <label>
              Type REMOVE to confirm
              <input
                value={acknowledgment}
                onChange={(event) => setAcknowledgment(event.target.value)}
                disabled={change.isPending}
                autoComplete="off"
              />
            </label>
          ) : null}
          <button
            type="submit"
            className={action === 'anonymise' ? 'danger' : undefined}
            disabled={
              !available(action) ||
              change.isPending ||
              (action === 'anonymise' && acknowledgment !== 'REMOVE')
            }
          >
            {change.isPending ? 'Saving…' : WORDS[action].confirm}
          </button>{' '}
          <button type="button" disabled={change.isPending} onClick={close}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          {available('deactivate') ? (
            <button type="button" disabled={!ready} onClick={() => choose('deactivate')}>
              {WORDS.deactivate.title}
            </button>
          ) : null}
          {available('reactivate') ? (
            <button type="button" disabled={!ready} onClick={() => choose('reactivate')}>
              {WORDS.reactivate.title}
            </button>
          ) : null}{' '}
          {available('anonymise') ? (
            <button type="button" className="danger" disabled={!ready} onClick={() => choose('anonymise')}>
              {WORDS.anonymise.title}
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
