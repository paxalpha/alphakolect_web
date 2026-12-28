import type { Queryable } from './db.js';

// The product switches (loans, investments): per business, off until an operator switches them on. Run through the CLI
// (scripts/product-access.ts, `admin:product-access`) with the MIGRATOR connection: tenancy.set_product_access is not
// granted to the API's role, so neither the API nor a business can set it. Each change is recorded in the database in
// the same transaction (platform.product_access_set) with its reason and the name the operator gave (not proof of
// identity).

export type Product = 'loans' | 'investments';

export async function setProductAccess(args: {
  migrator: Queryable;
  merchantId: string;
  product: Product;
  enabled: boolean;
  reason: string;
  by: string;
}): Promise<'ok' | 'invalid' | 'not_found'> {
  const [row] = await args.migrator.query<{ outcome: 'ok' | 'invalid' | 'not_found' }>(
    `SELECT outcome FROM tenancy.set_product_access($1, $2, $3, $4, $5)`,
    [args.merchantId, args.product, args.enabled, args.reason, args.by],
  );
  return row!.outcome;
}
