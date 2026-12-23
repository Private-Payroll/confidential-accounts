// The files two configurations could both type are typed by one: the wallet's names them and the scripts' leaves them out.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { GROUPS } from '../../lint/run.mjs';
import { TYPED_BY_WALLET_CONFIG } from '../../lint/typed-by-wallet.mjs';

test('a contract test that reaches into the wallet is typed by its configuration alone, and linted under it', () => {
  const scripts = readFileSync(new URL('../../tsconfig.scripts.json', import.meta.url), 'utf8');
  const left = /"exclude":\s*\[([^\]]*)\]/u.exec(scripts)?.[1] ?? '';
  // RED WHEN one is added to a list and not to the other, so it is typed twice, or by nothing.
  assert.ok(TYPED_BY_WALLET_CONFIG.length > 0);
  assert.deepEqual([...left.matchAll(/"([^"]+)"/gu)].map((m) => m[1]).sort(), [...TYPED_BY_WALLET_CONFIG].sort());
  for (const file of TYPED_BY_WALLET_CONFIG)
    assert.equal(GROUPS.find(([, holds]) => holds(file))[0], 'the wallet', file);
});
