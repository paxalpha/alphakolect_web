// What the owner of a private preview reads in the workspace's terminal: the addresses, the invented people and their
// passwords, and the six digits an authenticator app would show now. Run: bash .devcontainer/show.sh
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { totpCode } from './totp.mjs';

const accounts = JSON.parse(
  readFileSync(new URL('../../../.devcontainer/.preview/accounts.json', import.meta.url), 'utf8'),
);
const inbox = accounts.web.includes('localhost')
  ? 'http://localhost:8025'
  : accounts.web.replace('-3000.', '-8025.');
const person = (title, who) =>
  [
    title,
    `  email     ${who.email}`,
    `  password  ${who.password}`,
    ...(who.factor ? [`  code now  ${totpCode(who.factor.secret)}`] : []),
  ].join('\n');

process.stdout.write(
  [
    `AlphaKolect private preview. ${accounts.business}: every name and amount is invented.`,
    '',
    `Web app        ${accounts.web}`,
    `Caught emails  ${inbox}`,
    '',
    person('Business owner', accounts.owner),
    person('Cashier (staff)', accounts.cashier),
    person('Platform administrator', accounts.platform),
    person('Field agent', accounts.agent),
    person('Customer (for the phone app: the web app has no customer sign-in)', accounts.customer),
    '',
    'A six-digit code lasts 30 seconds. Run this again for a new one.',
    '',
  ].join('\n'),
);
