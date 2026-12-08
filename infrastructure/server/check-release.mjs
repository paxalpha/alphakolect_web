// Run on a BUILT release before anything is restarted (docs/mvp/SERVER_DEPLOYMENT.md). It only reads.
//
//   node infrastructure/server/check-release.mjs <release folder> --api-env <api.env> [--database-env <database.env>]
//
// The API and the web app are one release: both built, from one commit. Above all, a release whose database migration
// requires a second factor of business owners and administrators (PR 23) must carry the web screens that set it up and
// ask for it (PR 22), or those people are locked out. The configuration it will run with is checked too (check-env.mjs).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { environmentProblems, readEnvironment } from './check-env.mjs';

const root = process.argv[2];
if (!root) {
  process.stderr.write('FAILED: name the release folder\n');
  process.exit(1);
}
const at = (path) => join(root, path);
const has = (path, text) => existsSync(at(path)) && (!text || readFileSync(at(path), 'utf8').includes(text));
const problems = [];

const commit = existsSync(at('RELEASE_COMMIT')) ? readFileSync(at('RELEASE_COMMIT'), 'utf8').trim() : '';
if (!/^[0-9a-f]{40}$/.test(commit))
  problems.push('RELEASE_COMMIT is missing: the release was not made as written');
if (!has('apps/api/dist/server.js')) problems.push('the API is not built');
if (!has('apps/web/.next/BUILD_ID')) problems.push('the web app is not built');

const migrations = 'packages/db/prisma/migrations';
const secondFactor =
  existsSync(at(migrations)) &&
  readdirSync(at(migrations)).some((n) => n.endsWith('_merchant_second_factor'));
if (secondFactor) {
  const screens = [
    ['apps/web/src/auth/sign-in-form.tsx', '/login/enrol'],
    ['apps/web/src/auth/business-choice.tsx', 'mfa_enrollment'],
    ['apps/web/src/auth/enrol-factor.tsx', '/v1/auth/mfa/totp/confirm'],
    ['apps/web/.next/server/app/login/enrol/page.js'],
    ['apps/web/.next/server/app/login/code/page.js'],
  ];
  const missing = screens.filter(([path, text]) => !has(path, text)).map(([path]) => path);
  if (missing.length > 0)
    problems.push(
      `this release requires a second factor but its web screens are missing: ${missing.join(', ')}. Owners would be locked out`,
    );
}

const option = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
if (!option('--api-env')) problems.push('--api-env is required: the configuration is part of the release');
else {
  const { env, databaseFilePort } = readEnvironment(option('--api-env'), option('--database-env'));
  problems.push(...environmentProblems(env, databaseFilePort));
}

if (problems.length > 0) {
  process.stderr.write(`FAILED: do not restart.\n${problems.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(
  `release ${commit.slice(0, 12)}: API and web built${secondFactor ? ', second-factor migration with its web screens' : ''}\n`,
);
