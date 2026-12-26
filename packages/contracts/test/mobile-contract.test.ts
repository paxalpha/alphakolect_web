import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MOBILE_CONTRACT_URL,
  mobileDocument,
  REFERENCE_URL,
  renderMobileContract,
  renderReference,
} from '../scripts/mobile-contract.js';

const STALE = 'is stale: run pnpm --filter @alphakolect/contracts mobile:generate and commit the result';
const committed = (url: URL) => readFileSync(url, 'utf8').replace(/\r\n/g, '\n');

describe("the phone apps' contract", () => {
  it('is exactly what the contracts generate', () => {
    expect(committed(MOBILE_CONTRACT_URL), `mobile.v1.json ${STALE}`).toBe(renderMobileContract());
    expect(committed(REFERENCE_URL), `REFERENCE.md ${STALE}`).toBe(renderReference());
  });

  it('holds nothing of the web app: no operation of a business or the platform, no cookie', () => {
    const paths = Object.keys(mobileDocument().paths);
    expect(paths.filter((p) => /^\/v1\/(merchant|platform|webhooks)\b/.test(p))).toEqual([]);
    expect(renderMobileContract()).not.toMatch(/cookie|csrf/i);
  });
});
