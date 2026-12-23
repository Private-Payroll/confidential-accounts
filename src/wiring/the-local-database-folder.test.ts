/** RUN-WEB's own database folder: one per network, outside the repository, and named in one place only. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

import { productFiles, productRoots } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

import { localDatabaseBackupsDir, localDatabaseDir } from './deployment.js';

const ROOT = join(import.meta.dirname, '..', '..');
const CODE_OR_SHELL = /\.(?:ts|tsx|mjs|cjs|js|sh)$/u;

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
    const defining = 'src/wiring/deployment.ts';
    const scanned = productFiles(ROOT, [...productRoots(ROOT), 'apps', 'packages'], CODE_OR_SHELL);
    expect(scanned).toContain(defining);
    const spelled = scanned
      .filter((f) => f !== relative(ROOT, import.meta.filename) && f !== defining)
      .filter((f) => /Application Support.{0,4}confidential-accounts/su.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(spelled).toEqual([]);
  });

  // RED WHEN a module the service runs imports the launcher's database server or its binaries.
  it('is started by launcher and test tooling only: no module the service runs imports its server', () => {
    /* The scripts are the launchers, and start it. */
    const service = productFiles(
      ROOT,
      productRoots(ROOT).filter((at) => at !== 'scripts')
    )
      .filter((f) => !f.includes('/testing/') && !/\.test(-support)?\.tsx?$/u.test(f))
      .filter((f) =>
        /(?:from|import\()\s*'[^']*(?:embedded-server\.js|embedded-postgres)'/u.test(
          readFileSync(join(ROOT, f), 'utf8')
        )
      );
    expect(service).toEqual([]);
  });
});
