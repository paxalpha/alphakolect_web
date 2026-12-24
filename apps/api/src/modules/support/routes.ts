import type {
  OpenSupportTicketRequest,
  PageQuery,
  PlatformSupportQuery,
  PlatformSupportTicketDetail,
  PlatformSupportTicketList,
  SupportHoldRequest,
  SupportMessage,
  SupportPurgePreview,
  SupportReplyRequest,
  SupportStatusRequest,
  SupportTicket,
  SupportTicketDetail,
  SupportTicketList,
} from '@alphakolect/contracts';
import type { Request, RequestHandler } from 'express';
import type { Db } from '../../platform/db.js';
import { AppError, notFound } from '../../platform/errors.js';
import { decodeCursor, pageOf, type Positioned } from '../../platform/pagination.js';

// /v1/merchant/support/tickets and /v1/platform/support/tickets (contracts:
// packages/contracts/src/endpoints/support.ts). The session is authenticated and its permission checked by the policy
// middleware; the database checks it again under its locks and writes the change, its activity event and its outbox
// event together. Message text goes to the database and back to the people of the ticket, nowhere else.

const POSITION = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position_at`;

type TicketRow = {
  id: string;
  category: SupportTicket['category'];
  subject: string;
  state: SupportTicket['state'];
  created_at: Date;
  updated_at: Date;
};
type OpenedRow = {
  outcome: string;
  ticket_id: string;
  ticket_state: SupportTicket['state'];
  ticket_created_at: Date;
  ticket_updated_at: Date;
};
type StaffRow = TicketRow & { merchant_id: string; merchant_name: string };
type StoredMessage = { id: string; fromPlatform: boolean; body: string; createdAt: string };

const ticketOf = (r: TicketRow): SupportTicket => ({
  id: r.id,
  category: r.category,
  subject: r.subject,
  state: r.state,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});
const staffTicketOf = (r: StaffRow) => ({
  ...ticketOf(r),
  merchantId: r.merchant_id,
  merchantName: r.merchant_name,
});
const messagesOf = (messages: StoredMessage[]): SupportMessage[] =>
  messages.map((m) => ({ ...m, createdAt: new Date(m.createdAt).toISOString() }));

/** The contract requires it on every request that makes something. */
const idempotencyKey = (req: Request) => req.get('idempotency-key')!;
const context = (req: Request) => [req.ip ?? null, req.get('user-agent') ?? null, String(req.id)];

const REFUSALS: Record<string, () => AppError> = {
  forbidden: () => new AppError(403, 'FORBIDDEN', "You don't have permission to do this."),
  not_found: () => notFound('No such ticket'),
  closed: () => new AppError(409, 'SUPPORT_TICKET_CLOSED', 'This ticket is closed. Open a new one.'),
  branch_closed: () =>
    new AppError(
      409,
      'SUPPORT_BRANCH_CLOSED',
      'Your branch is closed, so you cannot open a ticket. Ask the business owner to move you to an open branch.',
    ),
  too_many_open: () =>
    new AppError(409, 'SUPPORT_TOO_MANY_OPEN', 'Five tickets are already open. Wait for one to be resolved.'),
  key_reused: () =>
    new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with another request'),
  daily_limit: () => new AppError(429, 'SUPPORT_DAILY_LIMIT', 'No more today. Try again tomorrow.'),
  not_allowed: () =>
    new AppError(409, 'SUPPORT_STATE_NOT_ALLOWED', 'The ticket cannot move to that state from here.'),
};
const check = (outcome: string) => {
  if (outcome === 'ok') return;
  const refusal = REFUSALS[outcome];
  if (!refusal) throw new Error(`unexpected support outcome ${outcome}`);
  throw refusal();
};

export function supportHandlers({ db }: { db: Db }) {
  const session = (req: Request) => req.auth!.sessionId;
  const ticketId = (req: Request) => String(req.params.ticketId);

  const listSupportTickets: RequestHandler = async (req, res) => {
    const query = req.query as unknown as PageQuery;
    const scope = `listSupportTickets|${req.auth!.merchantId}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await db.query<TicketRow & Positioned>(
      `SELECT *, ${POSITION} FROM support.list_tickets($1, $2, $3, $4)`,
      [session(req), after?.at ?? null, after?.id ?? null, query.limit],
    );
    const body: SupportTicketList = pageOf(rows, query.limit, scope, ticketOf);
    res.json(body);
  };

  const openSupportTicket: RequestHandler = async (req, res) => {
    const input = req.body as OpenSupportTicketRequest;
    const [row] = await db.query<OpenedRow>(
      'SELECT * FROM support.open_ticket($1, $2, $3, $4, $5, $6, $7, $8)',
      [session(req), input.category, input.subject, input.message, idempotencyKey(req), ...context(req)],
    );
    check(row!.outcome);
    // The caller may open tickets without being allowed to read them: a receipt of the stored ticket, no messages. A
    // repeated request gets it as it is now. Category and subject are the request's: a different one was refused.
    const body = ticketOf({
      id: row!.ticket_id,
      category: input.category,
      subject: input.subject,
      state: row!.ticket_state,
      created_at: row!.ticket_created_at,
      updated_at: row!.ticket_updated_at,
    });
    res.status(201).json(body);
  };

  const getSupportTicket: RequestHandler = async (req, res) => {
    const [row] = await db.query<TicketRow & { messages: StoredMessage[] }>(
      'SELECT * FROM support.get_ticket($1, $2)',
      [session(req), ticketId(req)],
    );
    if (!row) throw notFound('No such ticket');
    const body: SupportTicketDetail = { ...ticketOf(row), messages: messagesOf(row.messages) };
    res.json(body);
  };

  const replySupportTicket: RequestHandler = async (req, res) => {
    const input = req.body as SupportReplyRequest;
    const [row] = await db.query<{ outcome: string }>(
      'SELECT outcome FROM support.add_message($1, $2, $3, $4, $5, $6, $7)',
      [session(req), ticketId(req), input.message, idempotencyKey(req), ...context(req)],
    );
    check(row!.outcome);
    res.status(204).end();
  };

  const getSupportPurgePreview: RequestHandler = async (req, res) => {
    const [row] = await db.query<Record<'tickets' | 'messages' | 'held' | 'awaiting_delivery', string>>(
      'SELECT * FROM support.count_purgeable($1)',
      [session(req)],
    );
    check(row ? 'ok' : 'forbidden');
    const body: SupportPurgePreview = {
      tickets: Number(row!.tickets),
      messages: Number(row!.messages),
      held: Number(row!.held),
      awaitingDelivery: Number(row!.awaiting_delivery),
    };
    res.json(body);
  };

  const setPlatformSupportTicketHold: RequestHandler = async (req, res) => {
    const input = req.body as SupportHoldRequest;
    const [row] = await db.query<{ r: string }>('SELECT support.set_hold($1, $2, $3, $4, $5, $6, $7) AS r', [
      session(req),
      ticketId(req),
      input.held,
      input.reason,
      ...context(req),
    ]);
    check(row!.r);
    res.status(204).end();
  };

  const listPlatformSupportTickets: RequestHandler = async (req, res) => {
    const query = req.query as unknown as PlatformSupportQuery;
    const scope = `listPlatformSupportTickets|${query.state ?? ''}`;
    const after = decodeCursor(query.cursor, scope);
    const rows = await db.query<StaffRow & Positioned & { outcome: string }>(
      `SELECT *, ${POSITION} FROM support.list_staff_tickets($1, $2, $3, $4, $5, $6, $7, $8)`,
      [session(req), query.state ?? null, after?.at ?? null, after?.id ?? null, query.limit, ...context(req)],
    );
    if (rows[0]?.outcome === 'forbidden') check('forbidden');
    const body: PlatformSupportTicketList = pageOf(rows, query.limit, scope, staffTicketOf);
    res.json(body);
  };

  const getPlatformSupportTicket: RequestHandler = async (req, res) => {
    const [row] = await db.query<StaffRow & { outcome: string; messages: StoredMessage[] }>(
      'SELECT * FROM support.get_staff_ticket($1, $2, $3, $4, $5)',
      [session(req), ticketId(req), ...context(req)],
    );
    check(row!.outcome);
    const body: PlatformSupportTicketDetail = { ...staffTicketOf(row!), messages: messagesOf(row!.messages) };
    res.json(body);
  };

  const replyPlatformSupportTicket: RequestHandler = async (req, res) => {
    const input = req.body as SupportReplyRequest;
    const [row] = await db.query<{ outcome: string }>(
      'SELECT outcome FROM support.add_staff_message($1, $2, $3, $4, $5, $6, $7)',
      [session(req), ticketId(req), input.message, idempotencyKey(req), ...context(req)],
    );
    check(row!.outcome);
    res.status(204).end();
  };

  const setPlatformSupportTicketStatus: RequestHandler = async (req, res) => {
    const input = req.body as SupportStatusRequest;
    const [row] = await db.query<{ r: string }>('SELECT support.set_status($1, $2, $3, $4, $5, $6) AS r', [
      session(req),
      ticketId(req),
      input.status,
      ...context(req),
    ]);
    check(row!.r);
    res.status(204).end();
  };

  return {
    listSupportTickets,
    openSupportTicket,
    getSupportTicket,
    replySupportTicket,
    getSupportPurgePreview,
    setPlatformSupportTicketHold,
    listPlatformSupportTickets,
    getPlatformSupportTicket,
    replyPlatformSupportTicket,
    setPlatformSupportTicketStatus,
  };
}
