import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../../src/integrations/payments/fake-provider.js';
import { ngn } from '../../src/platform/money.js';
import { describeProviderContract } from './provider-contract.js';

describeProviderContract(
  'FakeProvider',
  () => new FakeProvider(),
  async (provider, va, amountMinor) => {
    (provider as FakeProvider).simulateInboundTransfer(va, ngn(amountMinor + 100n), 'funding', 100n);
  },
);

describe('FakeProvider specifics', () => {
  // The same contract on a deposit's fee as the real adapter (register §19.1, F-6).
  it.each([
    ['missing', undefined, 'fee_absent'],
    ['null', null, 'fee_absent'],
    ['zero', 0, 'fee_zero_unconfirmed'],
    ['negative', -1, 'fee_invalid'],
    ['fractional', 1.5, 'fee_invalid'],
    ['of the wrong type', {}, 'fee_invalid'],
    ['unsafe', 2 ** 53, 'fee_invalid'],
    ['above the payment', 1_001, 'fee_above_gross'],
    ['the whole payment', 1_000, 'net_below_one'],
  ])('a deposit whose fee is %s is refused', async (_name, raw, reason) => {
    const provider = new FakeProvider();
    const va = await provider.createVirtualAccount({ kind: 'merchant', ownerId: 'm', name: 'M' }, 'k');
    const inbound = provider.simulateInboundTransfer(
      { kind: 'va', providerRef: va.providerRef },
      ngn(1_000n),
      'funding',
      10n,
    );
    provider.stateFee(inbound.providerTxId, raw);
    await expect(provider.getTransaction(inbound.providerTxId)).rejects.toMatchObject({
      code: 'INVALID_EVENT',
      reason,
    });
  });

  it('a deposit answers with the payment and the fee it states, and the account gains the difference', async () => {
    const provider = new FakeProvider();
    const va = await provider.createVirtualAccount({ kind: 'merchant', ownerId: 'm', name: 'M' }, 'k');
    const ref = { kind: 'va', providerRef: va.providerRef } as const;
    const inbound = provider.simulateInboundTransfer(ref, ngn(1_000n), 'funding', 10n);
    expect(await provider.getTransaction(inbound.providerTxId)).toMatchObject({
      amount: ngn(1_000n),
      feeMinor: 10n,
    });
    expect(await provider.getBalance(ref)).toEqual(ngn(990n));
  });

  it('is deterministic', async () => {
    const owner = { kind: 'merchant', ownerId: 'm', name: 'M' } as const;
    const a = await new FakeProvider().createVirtualAccount(owner, 'k');
    const b = await new FakeProvider().createVirtualAccount(owner, 'k');
    expect(a).toEqual(b);
  });

  it('blocks transfers involving a closed account', async () => {
    const provider = new FakeProvider();
    const va = await provider.createVirtualAccount({ kind: 'customer', ownerId: 'c', name: 'C' }, 'k');
    const ref = { kind: 'va', providerRef: va.providerRef } as const;
    provider.simulateInboundTransfer(ref, ngn(600n), 'funding', 100n);
    await provider.closeVirtualAccount(va.providerRef);
    await expect(
      provider.transfer(
        ref,
        { kind: 'bank', bankCode: '000', accountNumber: '0000000000' },
        ngn(100n),
        'r',
        'i',
      ),
    ).rejects.toMatchObject({ code: 'ACCOUNT_CLOSED' });
  });

  it('reports the pooled balance across all accounts when no account is given', async () => {
    const provider = new FakeProvider();
    for (const id of ['a', 'b']) {
      const va = await provider.createVirtualAccount({ kind: 'customer', ownerId: id, name: id }, id);
      provider.simulateInboundTransfer(
        { kind: 'va', providerRef: va.providerRef },
        ngn(350n),
        'funding',
        100n,
      );
    }
    expect(await provider.getBalance()).toEqual(ngn(500n));
  });
});
