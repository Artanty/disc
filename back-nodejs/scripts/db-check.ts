import type { RowDataPacket } from 'mysql2/promise';
import { loadDbConfig } from '../src/config.js';
import { isoUtc, createDbPool } from '../src/db.js';

/** Read-only look at the database this backend will use: server, who it thinks we are, grants, tables, migrations. */
async function main(): Promise<void> {
  const db = loadDbConfig();
  console.log(`connecting to ${db.user}@${db.host}:${db.port}/${db.database} ...`);
  const pool = createDbPool(db, 1);
  try {
    const [serverRows] = await pool.query<RowDataPacket[]>('SELECT VERSION() AS version, CURRENT_USER() AS currentUser, @@hostname AS host');
    const server = serverRows[0];
    if (!server) throw new Error('server identity query returned nothing');
    console.log(`server        ${server.version} on ${server.host}`);
    console.log(`authenticated ${server.currentUser}`);
    const [grants] = await pool.query<RowDataPacket[]>('SHOW GRANTS');
    for (const g of grants) console.log(`grant         ${Object.values(g)[0]}`);

    const [tables] = await pool.query<RowDataPacket[]>(
      'SELECT table_name AS name, engine, table_rows AS rows_ FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name',
      [db.database],
    );
    if (tables.length === 0) {
      console.log('tables        none — run `npm run migrate`');
    } else {
      for (const t of tables) console.log(`table         ${String(t.name).padEnd(20)} ${String(t.engine).padEnd(8)} ~${String(t.rows_)} rows`);
    }

    try {
      const [versions] = await pool.query<RowDataPacket[]>('SELECT version, applied_at FROM schema_migrations ORDER BY version');
      for (const v of versions) console.log(`migration     ${v.version} applied ${isoUtc(String(v.applied_at))}`);
    } catch {
      console.log('migrations    schema_migrations missing — run `npm run migrate`');
    }
    console.log('ok');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  const code = (err as { code?: string }).code ?? '';
  console.error(`database check failed: ${code || ''} ${(err as Error).message}`.trim());
  if (code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_HOST_NOT_PRIVILEGED') {
    console.error('hint: the MySQL user is bound to allowed IPs — add this machine IP in the hosting panel (or check user/password).');
  }
  process.exit(1);
});
