import { loadDbConfig } from '../src/config.js';
import { createDbPool } from '../src/db.js';
import { generateApiKey } from '../src/keys.js';
import { createApiKey } from '../src/store/apiKeys.js';

/** Create an API key from the command line; the same thing POST /api-keys does. Prints the key once. */
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  const name = arg('name') ?? 'cli';
  const host = arg('host');
  if (!host) {
    console.error('usage: npm run key:create -- --host <client host or id> [--name <label>]');
    process.exit(2);
  }
  const pool = createDbPool(loadDbConfig(), 1);
  try {
    const generated = generateApiKey();
    const id = await createApiKey(pool, { name, host, hash: generated.hash, prefix: generated.prefix });
    console.log(`api key #${id} "${name}" for host "${host}"`);
    console.log(`key: ${generated.key}`);
    console.log('shown once — store it now');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error('key:create failed:', err);
  process.exit(1);
});
