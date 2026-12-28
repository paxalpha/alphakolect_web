import type { Schemas } from '../api/client';

/** The account to pay, as words. Nothing here moves money: the business pays it from its own bank. */
export function AccountDetails({ account }: { account: Schemas['PaymentAccount'] }) {
  return (
    <>
      <dl>
        <dt>Account number</dt>
        <dd>{account.accountNumber}</dd>
        <dt>Bank</dt>
        <dd>{account.bankName}</dd>
        <dt>Account name</dt>
        <dd>{account.accountName}</dd>
      </dl>
      {account.instructions ? <p style={{ whiteSpace: 'pre-line' }}>{account.instructions}</p> : null}
    </>
  );
}
