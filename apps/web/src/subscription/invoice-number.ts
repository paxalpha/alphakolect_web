/** An invoice's number as it is written: six digits or more. */
export const invoiceNumber = (n: number | null | undefined): string =>
  n === null || n === undefined ? '—' : String(n).padStart(6, '0');
