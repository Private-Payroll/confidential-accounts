/** A compiled contract's `contract-info.json` is read only in the shape the artifact reader uses. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ARTIFACTS, readContract } from 'vaults-contracts/scripts/artifact-scan';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

describe("A CONTRACT'S COMPILER FACTS ARE READ ONLY IN THE SHAPE THE READER KNOWS", () => {
  it('a contract-info.json missing a part the reader uses is refused, never read as undefined', async () => {
    const spec = ARTIFACTS[0]!;
    const text = readFileSync(join(ROOT, spec.managed, 'compiler', 'contract-info.json'), 'utf8');
    const root = mkdtempSync(join(tmpdir(), 'artifact-scan-'));
    mkdirSync(join(root, spec.managed, 'compiler'), { recursive: true });
    writeFileSync(
      join(root, spec.managed, 'compiler', 'contract-info.json'),
      text.replace(/"exported"\s*:\s*(true|false)/u, '"exported": "yes"')
    );
    // RED WHEN: contract-info.json is taken in whatever shape it arrives.
    await expect(readContract(root, spec)).rejects.toThrow(/not in the shape this reader knows/u);
  });
});
