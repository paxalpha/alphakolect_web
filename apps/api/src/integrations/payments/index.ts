import type { Config } from '../../platform/config.js';
import { FakeProvider } from './fake-provider.js';
import type { PaymentProvider } from './provider.js';
import { TransactPayProvider } from './transactpay-provider.js';

/**
 * The provider the configuration names (production refuses the fake at startup), or none when payments are disabled:
 * there is then nothing that could call out or report a success.
 */
export function createPaymentProvider(config: Pick<Config, 'payments'>): PaymentProvider | null {
  if (config.payments.provider === 'disabled') return null;
  return config.payments.transactPay
    ? new TransactPayProvider(config.payments.transactPay)
    : new FakeProvider();
}
