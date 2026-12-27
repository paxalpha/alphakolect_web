import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { call } from '../e2e/support/browser';

export type Json = Record<string, any>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';

/** A request from the signed-in page; anything but success stops the walk, naming what was refused. */
export async function api(page: Page, method: Method, path: string, body?: unknown) {
  const res = await call(page, method, path, body, { idempotencyKey: randomUUID() });
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}

/** Every item of a paged list. */
export async function all(page: Page, path: string) {
  const items: Json[] = [];
  let cursor: string | null = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const res: Json = await api(page, 'GET', `${path}${sep}limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    items.push(...res.items);
    cursor = res.nextCursor;
  } while (cursor);
  return items;
}
