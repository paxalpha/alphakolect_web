// The six digits an authenticator app would show (RFC 6238: SHA-1, 30-second steps), for the demonstration and the
// tests, which have no phone. Synthetic accounts only.
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** @param {string} text */
function decode(text) {
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const letter of text.replace(/[\s=]/g, '').toUpperCase()) {
    const index = BASE32.indexOf(letter);
    if (index < 0) throw new Error('not a base32 key');
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/**
 * The code for the key, `ahead` steps after the current one. The server takes each step once and one step either side
 * of now, so a second code within the same half minute is asked for with `ahead` 1.
 *
 * @param {string} secret the base32 key shown at enrolment
 * @param {number} [ahead]
 */
export function totpCode(secret, ahead = 0, atMs = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000) + ahead));
  const mac = createHmac('sha1', decode(secret)).update(counter).digest();
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
