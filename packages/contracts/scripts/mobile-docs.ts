// Write the generated files of the phone apps' package in docs/api/.
//   pnpm --filter @alphakolect/contracts mobile:generate
import { writeFileSync } from 'node:fs';
import {
  MOBILE_CONTRACT_URL,
  REFERENCE_URL,
  renderMobileContract,
  renderReference,
} from './mobile-contract.js';

writeFileSync(MOBILE_CONTRACT_URL, renderMobileContract());
writeFileSync(REFERENCE_URL, renderReference());
process.stdout.write('Wrote docs/api/mobile.v1.json and docs/api/REFERENCE.md\n');
