// Applies the migrations as the schema's owner, whose url the service never holds; prints the host and database, never the password.
import { basename } from 'node:path';

import postgres from 'postgres';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { describeDb, loadEnvFile, migrationEnvFile } from '../src/db/connect.js';
import { migrate } from '../src/db/migrate.js';

try {
  loadEnvFile(migrationEnvFile());
} catch (e: unknown) {
  console.error(`\n  ${messageOf(e)}\n`);
  process.exit(1);
}

const url = process.env.MIGRATION_DATABASE_URL;

if (url === undefined || url === '') {
  console.error(
    `\n  MIGRATION_DATABASE_URL is not set, so nothing was applied. Put the schema owner's url in ${basename(migrationEnvFile())}, never in .env\n` +
      '  (the service refuses to start holding it) and never on the command line, where it lands in your shell history.\n'
  );
  process.exit(1);
}

const sql = postgres(url, { onnotice: () => undefined });

try {
  console.log(`  database   ${describeDb(url)}`);
  const r = await migrate(sql, { log: (m) => console.log(`  ${m}`) });
  console.log(
    r.applied.length === 0
      ? `  up to date (${r.alreadyApplied.length} already applied)`
      : `  applied ${r.applied.length}: ${r.applied.join(', ')}`
  );
} catch (e: unknown) {
  console.error(`\n  MIGRATION FAILED\n\n  ${messageOf(e).split('\n').join('\n  ')}\n`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
