/** RUN-WEB's own database folder: one per network, outside the repository, and named in one place only. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import { localDatabaseBackupsDir, localDatabaseDir } from './deployment.js';

const ROOT = join(import.meta.dirname, '..', '..');
const SKIPPED = new Set(['node_modules', '.git', 'dist', 'lib', 'managed', 'managed-vault', 'public']);

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const at = join(dir, name);
    if (SKIPPED.has(name)) return [];
    if (statSync(at).isDirectory()) return filesUnder(at);
    return /\.(ts|tsx|mjs|cjs|js|sh)$/u.test(name) ? [at] : [];
  });

describe("RUN-WEB's database folder", () => {
  // RED WHEN the folder moves inside the repository, loses its network, or ignores the home folder it is given.
  it('is under the home folder, outside the repository, with one folder per network', () => {
    const home = join('/', 'Users', 'someone');
    expect(localDatabaseDir('preprod', home)).toBe(
      join(home, 'Library', 'Application Support', 'confidential-accounts', 'postgres', 'preprod')
    );
    expect(localDatabaseDir('preview', home)).not.toBe(localDatabaseDir('preprod', home));
    expect(localDatabaseDir('preprod').startsWith(homedir())).toBe(true);
    expect(relative(ROOT, localDatabaseDir('preprod')).startsWith('..')).toBe(true);
    /* RED WHEN the copies leave the data's own parent folder, or one network's copies mix with another's. */
    expect(localDatabaseBackupsDir('preprod', home)).toBe(
      join(home, 'Library', 'Application Support', 'confidential-accounts', 'backups', 'preprod')
    );
    expect(localDatabaseBackupsDir('preview', home)).not.toBe(localDatabaseBackupsDir('preprod', home));
  });

  // RED WHEN another shipped file spells the folder, or the scan never reaches the file that defines it.
  it('is spelled in no file but the one that defines it', () => {
    const defining = join(import.meta.dirname, 'deployment.ts');
    const scanned = ['src', 'scripts', 'apps', 'packages'].flatMap((d) => filesUnder(join(ROOT, d)));
    expect(scanned).toContain(defining);
    const spelled = scanned
      .filter((f) => f !== import.meta.filename && f !== defining)
      .filter((f) => /Application Support.{0,4}confidential-accounts/su.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f));
    expect(spelled).toEqual([]);
  });

  // RED WHEN a module the service runs imports the launcher's database server or its binaries.
  it('is started by launcher and test tooling only: no module the service runs imports its server', () => {
    const service = filesUnder(join(ROOT, 'src'))
      .filter((f) => !f.startsWith(join(ROOT, 'src', 'testing')) && !/\.test(-support)?\.tsx?$/u.test(f))
      .filter((f) =>
        /(?:from|import\()\s*'[^']*(?:embedded-server\.js|embedded-postgres)'/u.test(readFileSync(f, 'utf8'))
      )
      .map((f) => relative(ROOT, f));
    expect(service).toEqual([]);
  });
});
