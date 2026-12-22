// Decrypts one exported file to a folder outside the repository, for the person allowed to read it.
//
//   node infrastructure/ops/decrypt.mjs --file <something.csv.enc> --out <plain file>
//
// The result is readable personal data: keep it on this machine's encrypted disk and delete it after use.
import {
  OperationError,
  decryptFile,
  options,
  outsideRepository,
  passphrase,
  required,
  run,
  say,
} from './lib.mjs';

run(() => {
  const found = options();
  const file = required(found, 'file');
  const out = outsideRepository(required(found, 'out'), 'the decrypted file');
  if (!file.endsWith('.enc')) throw new OperationError('--file must name an .enc file');
  decryptFile(file, out, passphrase());
  say(`decrypted to ${out}`);
});
