import { rotatePublicFederationKeys } from './federation-runtime-entry.js';

// One operator command: replace the key seed, stop the delivery process, run this,
// start the delivery process. Safe to run again. It prints counts and never a key.
try {
  await rotatePublicFederationKeys();
} catch {
  process.stderr.write('public_federation_key_rotation_failed\n');
  process.exitCode = 1;
}
