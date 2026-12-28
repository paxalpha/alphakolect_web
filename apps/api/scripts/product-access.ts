// The product switches. Operator use only: loans and investments are off for every business until switched on.
//
//   pnpm --filter @alphakolect/api admin:product-access -- --merchant <id> --product loans|investments --state on|off --reason "<why>" --by "<your name>"
//
// Needs DATABASE_MIGRATOR_URL (the migrator role: the API's own role cannot do this).
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { createDb } from '../src/platform/db.js';
import { setProductAccess } from '../src/platform/product-access.js';

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
const USAGE =
  'Usage: admin:product-access -- --merchant <id> --product loans|investments --state on|off --reason "<why>" --by "<your name>"';

// pnpm passes the `--` separator through to the script; drop it, or every option would count as positional.
const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === '--' ? argv.slice(1) : argv,
  options: {
    merchant: { type: 'string' },
    product: { type: 'string' },
    state: { type: 'string' },
    reason: { type: 'string' },
    by: { type: 'string' },
  },
});
const input = z
  .object({
    merchant: z.uuid(),
    product: z.enum(['loans', 'investments']),
    state: z.enum(['on', 'off']),
    reason: z.string().trim().min(1).max(500),
    // Recorded as typed: it says who to ask, and is not proof of identity.
    by: z.string().trim().min(1).max(100),
  })
  .safeParse(values);
if (!input.success) fail(USAGE);

const env = z
  .object({ DATABASE_MIGRATOR_URL: z.url({ protocol: /^postgres(ql)?$/ }) })
  .safeParse(process.env);
// Names only: the value (which holds credentials) is never printed.
if (!env.success) fail('Invalid configuration: DATABASE_MIGRATOR_URL');

const db = createDb(env.data!.DATABASE_MIGRATOR_URL);
try {
  const { merchant, product, state, reason, by } = input.data!;
  const outcome = await setProductAccess({
    migrator: db,
    merchantId: merchant,
    product,
    enabled: state === 'on',
    reason,
    by,
  });
  if (outcome !== 'ok') fail(`Refused: ${outcome}`);
  process.stdout.write(`${product} is now ${state} for ${merchant}.\n`);
} finally {
  await db.close();
}
