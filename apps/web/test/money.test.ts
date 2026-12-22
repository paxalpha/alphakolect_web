import { describe, expect, it } from 'vitest';
import { formatMoney, parseAmount } from '../src/money';

const naira = (amountMinor: string) => formatMoney({ amountMinor, currency: 'NGN' });

describe('money as text', () => {
  it.each([
    ['0', 'NGN 0.00'],
    ['5', 'NGN 0.05'],
    ['150000', 'NGN 1,500.00'],
    ['-123456789', 'NGN -1,234,567.89'],
    ['900719925474099312', 'NGN 9,007,199,254,740,993.12'],
  ])('shows %s kobo exactly', (kobo, text) => {
    expect(naira(kobo)).toBe(text);
  });

  it('shows a dash for something that is not a kobo string', () => {
    expect(naira('1.5')).toBe('—');
  });

  it.each([
    ['1500', '150000'],
    ['1,500.5', '150050'],
    [' 0.05 ', '5'],
    ['0', '0'],
    ['9007199254740993.12', '900719925474099312'],
  ])('reads %j exactly', (typed, kobo) => {
    expect(parseAmount(typed)).toBe(kobo);
  });

  it.each(['', '1e3', '-5', '1,5', '0.001', '12.', '.5', '1 500', 'NGN 5', '99999999999999999999'])(
    'refuses %j',
    (typed) => {
      expect(parseAmount(typed)).toBeUndefined();
    },
  );
});
