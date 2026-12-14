import { loadDbConfig } from '../src/config.js';
import { isoUtc } from '../src/db.js';
import { applyMigrations, migrationStatus, openMigrationConnection } from '../src/migrate.js';

async function main(): Promise<void> {
  const statusOnly = process.argv.includes('--status');
  const conn = await openMigrationConnection(loadDbConfig());
  try {
    if (statusOnly) {
      const status = await migrationStatus(conn);
      for (const m of status) {
        console.log(`${m.applied_at === null ? 'pending' : 'applied'}  ${m.version}${m.applied_at ? `  (${isoUtc(m.applied_at)})` : ''}`);
      }
      return;
    }
    const done = await applyMigrations(conn);
    if (done.length === 0) {
      console.log('database is up to date — no pending migrations');
    } else {
      for (const version of done) console.log(`applied  ${version}`);
    }
  } finally {
    await conn.end();
  }
}

main().catch((err: unknown) => {
  console.error('migrate failed:', err);
  process.exit(1);
});
