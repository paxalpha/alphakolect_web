import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// Announcements and FAQs over HTTP (P12 §4.6): the platform team writes, a business reads, and who is refused.

const { app, auth } = await createTestApp();
const { owner, business, member, platformAdmin, call } = tenancyFixtures(app, auth);

const PLATFORM = '/v1/platform/support';
const MERCHANT = '/v1/merchant/support';
const key = () => `test-${randomBytes(8).toString('hex')}`;
const titles = (body: { items: { title: string }[] }) => body.items.map((a) => a.title);

describe('announcements', () => {
  it('reach their businesses, are changed, and a repeated publish makes one', async () => {
    const [a, b] = [await business('News A'), await business('News B')];
    const admin = await platformAdmin();
    const title = `Only A ${key()}`;
    const publish = () =>
      call(admin.token, 'post', `${PLATFORM}/announcements`, {
        title,
        body: 'The words',
        merchantIds: [a.merchantId],
      }).set('Idempotency-Key', 'one-publish-key');
    const first = await publish();
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((await publish()).body.id).toBe(first.body.id);

    expect(titles((await call(a.owner.token, 'get', `${MERCHANT}/announcements`)).body)).toContain(title);
    expect(titles((await call(b.owner.token, 'get', `${MERCHANT}/announcements`)).body)).not.toContain(title);
    const listed = (await call(admin.token, 'get', `${PLATFORM}/announcements`)).body.items.filter(
      (x: { title: string }) => x.title === title,
    );
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ allBusinesses: false, toldAt: null });

    const changed = await call(admin.token, 'put', `${PLATFORM}/announcements/${first.body.id}`, {
      title: `${title} changed`,
      body: 'New words',
      expiresAt: null,
    });
    expect(changed.status).toBe(204);
    expect(titles((await call(a.owner.token, 'get', `${MERCHANT}/announcements`)).body)).toContain(
      `${title} changed`,
    );
  });
});

describe('an end before the start', () => {
  it('is a validation error when publishing and when changing', async () => {
    const admin = await platformAdmin();
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    const publish = (body: object) =>
      call(admin.token, 'post', `${PLATFORM}/announcements`, body).set('Idempotency-Key', key());
    const words = { title: 'Window', body: 'Words' };
    expectError(await publish({ ...words, publishAt: day(2), expiresAt: day(1) }), 400, 'VALIDATION_ERROR');
    expectError(await publish({ ...words, expiresAt: day(-1) }), 400, 'VALIDATION_ERROR');
    const made = await publish({ ...words, publishAt: day(2) });
    expect(made.status).toBe(201);
    const change = (expiresAt: string) =>
      call(admin.token, 'put', `${PLATFORM}/announcements/${made.body.id}`, { ...words, expiresAt });
    expectError(await change(day(1)), 400, 'VALIDATION_ERROR');
    expect((await change(day(3))).status).toBe(204);
  });
});

describe('FAQs', () => {
  it('a business sees a FAQ once it is published', async () => {
    const a = await business('News A');
    const admin = await platformAdmin();
    const question = `How ${key()}?`;
    const made = await call(admin.token, 'post', `${PLATFORM}/faqs`, {
      question,
      answer: 'So.',
      position: 1,
      published: false,
    }).set('Idempotency-Key', key());
    expect(made.status).toBe(201);
    const asked = async () =>
      (await call(a.owner.token, 'get', `${MERCHANT}/faqs`)).body.items.map(
        (f: { question: string }) => f.question,
      );
    expect(await asked()).not.toContain(question);
    const published = { question, answer: 'So.', position: 1, published: true };
    expect((await call(admin.token, 'put', `${PLATFORM}/faqs/${made.body.id}`, published)).status).toBe(204);
    expect(await asked()).toContain(question);
  });
});

describe('a repeated FAQ addition', () => {
  it('adds one, and the key with other words is refused', async () => {
    const admin = await platformAdmin();
    const faq = { question: `Twice ${key()}?`, answer: 'Once.', position: 1, published: false };
    const add = (body: object) =>
      call(admin.token, 'post', `${PLATFORM}/faqs`, body).set('Idempotency-Key', 'one-faq-key');
    const first = await add(faq);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((await add(faq)).body.id).toBe(first.body.id);
    expectError(await add({ ...faq, answer: 'Other.' }), 409, 'IDEMPOTENCY_KEY_REUSED');
    const listed = (await call(admin.token, 'get', `${PLATFORM}/faqs`)).body.items.filter(
      (f: { question: string }) => f.question === faq.question,
    );
    expect(listed).toHaveLength(1);
  });
});

describe('refusals', () => {
  it('a business cannot write, a colleague without the permission cannot read, a reader cannot publish', async () => {
    const a = await business('News A');
    const colleague = await member(a, 'staff');
    const reader = await platformAdmin('support');
    await owner.query(
      `INSERT INTO identity.platform_membership_grants (platform_membership_id, permission) VALUES ($1, 'platform.support.read')`,
      [reader.membershipId],
    );
    const announcement = { title: 'No', body: 'No' };
    const faq = { question: 'No?', answer: 'No.', position: 1, published: true };
    expectError(
      await call(a.owner.token, 'post', `${PLATFORM}/announcements`, announcement).set(
        'Idempotency-Key',
        key(),
      ),
      403,
      'WRONG_AUDIENCE',
    );
    expectError(await call(colleague.token, 'get', `${MERCHANT}/announcements`), 403, 'FORBIDDEN');
    expectError(await call(colleague.token, 'get', `${MERCHANT}/faqs`), 403, 'FORBIDDEN');
    expect((await call(reader.token, 'get', `${PLATFORM}/announcements`)).status).toBe(200);
    expectError(
      await call(reader.token, 'post', `${PLATFORM}/announcements`, announcement).set(
        'Idempotency-Key',
        key(),
      ),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(reader.token, 'post', `${PLATFORM}/faqs`, faq).set('Idempotency-Key', key()),
      403,
      'FORBIDDEN',
    );
  });
});
