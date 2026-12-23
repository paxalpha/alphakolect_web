import type {
  AnnouncementList,
  FaqList,
  FaqRequest,
  PlatformAnnouncementList,
  PublishAnnouncementRequest,
  UpdateAnnouncementRequest,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { Db } from '../../platform/db.js';
import { AppError, notFound } from '../../platform/errors.js';

// Announcements and FAQs (contracts: packages/contracts/src/endpoints/announcements.ts). The session is authenticated
// and its permission checked by the policy middleware; the database checks it again.

type AnnouncementRow = {
  id: string;
  title: string;
  body: string;
  publish_at: Date;
  expires_at: Date | null;
};
type StaffRow = AnnouncementRow & { all_businesses: boolean; fanned_out_at: Date | null };

const announcementOf = (r: AnnouncementRow) => ({
  id: r.id,
  title: r.title,
  body: r.body,
  publishAt: r.publish_at.toISOString(),
  expiresAt: r.expires_at?.toISOString() ?? null,
});
const context = (req: Request) => [req.ip ?? null, req.get('user-agent') ?? null, String(req.id)];

const refused = (outcome: string) => {
  if (outcome === 'ok') return;
  if (outcome === 'forbidden') throw new AppError(403, 'FORBIDDEN', "You don't have permission to do this.");
  if (outcome === 'not_found') throw notFound('Not found');
  if (outcome === 'invalid_targets')
    throw new AppError(400, 'VALIDATION_ERROR', 'One of those businesses does not exist.');
  if (outcome === 'key_reused')
    throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with another request');
  throw new Error(`unexpected announcement outcome ${outcome}`);
};

export function supportContentHandlers({ db }: { db: Db }) {
  const session = (req: Request) => req.auth!.sessionId;
  const faqs = async (req: Request): Promise<FaqList> => ({
    items: await db.query('SELECT id, question, answer, position, published FROM support.list_faqs($1)', [
      session(req),
    ]),
  });

  const listAnnouncements: RequestHandler = async (req, res) => {
    const rows = await db.query<AnnouncementRow>('SELECT * FROM support.list_announcements($1)', [
      session(req),
    ]);
    const body: AnnouncementList = { items: rows.map(announcementOf) };
    res.json(body);
  };

  const listPlatformAnnouncements: RequestHandler = async (req, res) => {
    const rows = await db.query<StaffRow>('SELECT * FROM support.list_staff_announcements($1)', [
      session(req),
    ]);
    const body: PlatformAnnouncementList = {
      items: rows.map((r) => ({
        ...announcementOf(r),
        allBusinesses: r.all_businesses,
        toldAt: r.fanned_out_at?.toISOString() ?? null,
      })),
    };
    res.json(body);
  };

  const publishAnnouncement: RequestHandler = async (req, res) => {
    const input = req.body as PublishAnnouncementRequest;
    // an end that is not after the start is the database's check; answer it as a validation error
    if (
      input.expiresAt &&
      Date.parse(input.expiresAt) <= Date.parse(input.publishAt ?? new Date().toISOString())
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The end must be after the start.');
    }
    const [row] = await db.query<{ outcome: string; announcement_id: string }>(
      `SELECT outcome, announcement_id FROM support.publish_announcement($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        session(req),
        input.title,
        input.body,
        input.merchantIds ?? null,
        input.publishAt ?? null,
        input.expiresAt ?? null,
        req.get('idempotency-key')!,
        ...context(req),
      ],
    );
    refused(row!.outcome);
    res.status(201).json({ id: row!.announcement_id });
  };

  const updateAnnouncement: RequestHandler = async (req, res) => {
    const input = req.body as UpdateAnnouncementRequest;
    const [row] = await db.query<{ r: string }>(
      'SELECT support.update_announcement($1, $2, $3, $4, $5, $6, $7, $8) AS r',
      [
        session(req),
        String(req.params.announcementId),
        input.title,
        input.body,
        input.expiresAt,
        ...context(req),
      ],
    );
    refused(row!.r);
    res.status(204).end();
  };

  const listFaqs: RequestHandler = async (req, res) => {
    res.json(await faqs(req));
  };
  const listPlatformFaqs: RequestHandler = listFaqs;

  const setFaq = async (req: Request, id: string | null) => {
    const input = req.body as FaqRequest;
    const [row] = await db.query<{ outcome: string; faq_id: string }>(
      'SELECT outcome, faq_id FROM support.set_faq($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [session(req), id, input.question, input.answer, input.position, input.published, ...context(req)],
    );
    refused(row!.outcome);
    return row!.faq_id;
  };
  const createFaq: RequestHandler = async (req, res) => {
    res.status(201).json({ id: await setFaq(req, null) });
  };
  const updateFaq: RequestHandler = async (req, res) => {
    await setFaq(req, String(req.params.faqId));
    res.status(204).end();
  };

  return {
    listAnnouncements,
    listFaqs,
    listPlatformAnnouncements,
    publishAnnouncement,
    updateAnnouncement,
    listPlatformFaqs,
    createFaq,
    updateFaq,
  };
}
