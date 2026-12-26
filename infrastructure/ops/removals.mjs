// What was removed, kept across a restore (CONTINUOUS_RECOVERY.md section 5), for a database that recovery.sh does not
// run: a managed one, which restores into a NEW server beside the old one. Ids only, never a name.
//
//   node infrastructure/ops/removals.mjs --out <list>          from the database as it was
//   node infrastructure/ops/removals.mjs --compare <list>      from the restored one: what has come back
//
// Which database is read is ALPHAKOLECT_DATABASE_URL (its migrator), or the compose one without it; --database names
// another database of the same server.
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import {
  MAIN_DATABASE,
  OperationError,
  databaseName,
  options,
  outsideRepository,
  query,
  required,
  run,
  say,
} from './lib.mjs';

const LINE = /^(customer|ticket) ([0-9a-f-]{36}) ([0-9a-f-]{36}) (\S+)$/;
const rows = (text) => text.replace(/\r/g, '').split('\n').filter(Boolean);

run(() => {
  const found = options();
  const database = databaseName(found.database ?? MAIN_DATABASE);
  // A database with no business in it is refused: an empty one would read as "nothing was removed".
  if (query(database, 'SELECT count(*) > 0 FROM tenancy.merchants').trim() !== 't')
    throw new OperationError('no business in this database: it is not the one to read');
  const tickets = query(database, `SELECT to_regclass('support.tickets') IS NOT NULL`).trim() === 't';

  if (found.compare) {
    const lines = rows(readFileSync(required(found, 'compare'), 'utf8')).map((line) => {
      const match = LINE.exec(line);
      if (!match) throw new OperationError('the list holds a line that is not one of its own');
      return { kind: match[1], id: match[3], line };
    });
    const ids = (kind) => `'{${lines.filter((l) => l.kind === kind).map((l) => l.id).join(',')}}'::uuid[]`;
    const back = rows(
      query(
        database,
        `SELECT concat_ws(' ', 'customer', merchant_id, id) FROM customers.customers
          WHERE id = ANY (${ids('customer')}) AND status <> 'anonymised'`,
      ),
    );
    if (tickets)
      back.push(
        ...rows(
          query(
            database,
            `SELECT concat_ws(' ', 'ticket', merchant_id, id) FROM support.tickets
              WHERE NOT (id = ANY (${ids('ticket')}))`,
          ),
        ),
      );
    for (const line of back) say(line);
    say(back.length ? `REDO: ${back.length} removal(s) came back` : 'nothing that had been removed came back');
    return;
  }

  const out = outsideRepository(required(found, 'out'), 'the list');
  const list = rows(
    query(
      database,
      `SELECT concat_ws(' ', 'customer', merchant_id, id, to_char(anonymised_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
         FROM customers.customers WHERE status = 'anonymised'`,
    ),
  );
  if (tickets)
    list.push(...rows(query(database, `SELECT concat_ws(' ', 'ticket', merchant_id, id, '-') FROM support.tickets`)));
  writeFileSync(out, list.map((line) => `${line}\n`).join(''), { flag: 'wx', mode: 0o600 });
  say(`list written: ${list.length} line(s)`);
  process.exitCode = 0;
});
