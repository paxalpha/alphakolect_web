import type { MoneyText } from '../money';

/** A large negative equity straight after opening balances is expected, and says what is still to be entered. */
export function EquityNote({ equity }: { equity: MoneyText }) {
  if (!equity.amountMinor.startsWith('-')) return null;
  return (
    <p className="hint">
      Equity is below zero when balances brought over are recorded as owed to customers, without the cash and
      bank that hold them. Enter what the business held on that day with a journal entry under Ledger.
    </p>
  );
}
