import { loadConfig } from './config.js';
import { buildSyntheticFederationRuntime } from './synthetic-federation-runtime.js';

// This separate entry point is selected only by the owned two-server fixture.
// It is not the image CMD and has no automatic activation from ordinary env.
try {
  const [flag, first, second, ...extra] = process.argv.slice(2);
  const publicationExecutorToken =
    process.env.SAKER_LOCAL_PUBLICATION_EXECUTOR_TOKEN;
  const federationExecutorToken =
    process.env.SAKER_SYNTHETIC_FEDERATION_EXECUTOR_TOKEN;
  if (
    flag !== '--owned-synthetic-pair' ||
    first === undefined ||
    second === undefined ||
    extra.length !== 0 ||
    publicationExecutorToken === undefined ||
    federationExecutorToken === undefined
  )
    throw new Error('synthetic_federation_configuration_rejected');
  const config = loadConfig();
  const app = await buildSyntheticFederationRuntime(config, {
    peerOrigins: [first, second],
    publicationExecutorToken,
    federationExecutorToken,
  });
  await app.listen({ host: config.host, port: config.port });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
} catch {
  // Neither dependency errors nor configuration objects may print credentials.
  process.stderr.write('synthetic_federation_startup_failed\n');
  process.exitCode = 1;
}
