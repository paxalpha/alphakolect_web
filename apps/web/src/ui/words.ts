/** A code such as `savings.money_moved` in words: "Money moved (savings)". */
export function inWords(code: string): string {
  const [area = '', ...rest] = code.split('.');
  const spaced = (text: string) => text.replaceAll('_', ' ');
  const what = spaced(rest.join(' ') || area);
  const said = what.charAt(0).toUpperCase() + what.slice(1);
  return rest.length ? `${said} (${spaced(area)})` : said;
}
