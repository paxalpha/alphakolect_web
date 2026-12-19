import { endpoints, ErrorResponse, getHealth, PAYMENTS_UNAVAILABLE } from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  testRefundHandlers,
  testRefundRecoveryHandlers,
  unavailablePaymentHandlers,
} from '../src/modules/payments/routes.js';
import { createTestApp } from './support/app.js';
import { requiredHeaders } from './support/ledger.js';
import { paymentBodies } from './support/payments.js';
import { tenancyFixtures } from './support/tenancy.js';

// Responses the API actually sends must satisfy the contract schemas (the same schemas the OpenAPI
// document and the typed client are generated from).

const { app } = await createTestApp();
const off = await createTestApp({ paymentProvider: null });
const { business, platformAdmin, call } = tenancyFixtures(off.app, off.auth);

// A status an operation can answer and does not declare would be invisible to every client of the contract. With payments
// disabled, every payment operation answers 503: the contract must say so, for exactly those operations.
describe('payments switched off: every answer is declared by the contract', () => {
  const declaring = Object.entries(endpoints).filter(([, e]) => 503 in e.responses);

  it('exactly the operations that can answer unavailable declare it', () => {
    expect(declaring.map(([id]) => id).sort()).toEqual(
      [
        ...Object.keys(unavailablePaymentHandlers()),
        ...Object.keys(testRefundHandlers()),
        ...Object.keys(testRefundRecoveryHandlers()),
        'runTestCheckout',
      ].sort(),
    );
  });

  it('what each of them answers is a status it declares, in the declared shape', async () => {
    // A well-formed id of nothing (the contract's Id is a UUIDv7): validation passes, so the answer is the route's own.
    const nothing = '01900000-0000-7000-8000-00000000dead';
    const owner = (await business()).owner;
    const admin = await platformAdmin();
    const bodies: Record<string, object> = {
      runTestCheckout: paymentBodies.runTestCheckout(),
      requestTestRefund: paymentBodies.requestTestRefund(),
      classifyWalletReceipt: { accountId: nothing },
      resolveUnmatchedTransaction: { resolution: 'dismissed', note: 'Conformance' },
      resolveReconciliationFinding: { note: 'Conformance' },
      receivePaystackEvent: {},
      receiveTestRefundWebhook: {},
      requeueTestRefund: paymentBodies.requeueTestRefund(),
      proposeTestRefundFinality: paymentBodies.proposeTestRefundFinality(),
      verifyTestRefundFinality: paymentBodies.verifyTestRefundFinality(),
    };
    for (const [id, endpoint] of declaring) {
      const path = endpoint.path.replace(/\{[^}]+\}/g, nothing);
      const token = path.startsWith('/v1/merchant/')
        ? owner.token
        : path.startsWith('/v1/platform/')
          ? admin.token
          : null;
      // A session is the cookie, with the Origin and the CSRF header on a change; the webhook has none.
      const method = endpoint.method === 'get' ? 'get' : 'post';
      const res = token
        ? await call(token, method, path, bodies[id]).set(requiredHeaders(id))
        : await request(off.app).post(path).send(bodies[id]);
      const declared = (endpoint.responses as Record<number, { schema?: typeof ErrorResponse }>)[res.status];
      expect(declared, `${id} answered ${res.status}, which its contract does not declare`).toBeDefined();
      expect(declared!.schema!.safeParse(res.body).success, JSON.stringify(res.body)).toBe(true);
      expect([id, res.status, res.body.error?.code]).toEqual([id, 503, PAYMENTS_UNAVAILABLE]);
    }
  });
});

describe('responses conform to the contracts', () => {
  it('GET /v1/health matches its 200 schema', async () => {
    const res = await request(app).get('/v1/health');
    expect(res.status).toBe(200);
    expect(getHealth.responses[200].schema.safeParse(res.body).success).toBe(true);
  });

  it.each([
    ['unknown route (404)', () => request(app).get('/v1/does-not-exist')],
    [
      'malformed JSON (400)',
      () => request(app).post('/v1/health').set('content-type', 'application/json').send('{'),
    ],
  ])('%s uses the ErrorResponse envelope', async (_label, send) => {
    const res = await send();
    const parsed = ErrorResponse.safeParse(res.body);
    expect(parsed.success, JSON.stringify(res.body)).toBe(true);
    expect(parsed.data?.error.requestId).toBe(res.headers['x-request-id']);
  });
});
