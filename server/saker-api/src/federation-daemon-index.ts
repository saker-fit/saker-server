import { main } from './federation-runtime-entry.js';

// The delivery process. It exits cleanly when public federation is off, so a package
// can always define this service. Neither errors nor settings may print credentials.
try {
  await main();
} catch {
  process.stderr.write('public_federation_startup_failed\n');
  process.exitCode = 1;
}
