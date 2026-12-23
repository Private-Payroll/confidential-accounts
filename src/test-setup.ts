/**
 * Setup every test file loads: the testing library's own wait budget (it ignores `testTimeout`), test-only project ids,
 * and the guard on synchronous matchers. Do not raise the wait to cover a race: await the thing that settles it.
 */
import { configure } from '@testing-library/dom';
import { NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import { chai } from 'vitest';

import { refusePromisesToSyncMatchers } from './testing/no-promise-to-a-sync-matcher.js';

configure({ asyncUtilTimeout: 5000 });

/** Gives every network whose record names a project setting a test-only value, so its build loads; a value already set is kept. */
for (const id of NETWORK_IDS) {
  const token = networkRecord(id).endpoints?.projectToken ?? null;
  if (token !== null && (process.env[token.setting] ?? '') === '')
    process.env[token.setting] = `a project id only a test knows: ${id}`;
}

refusePromisesToSyncMatchers(chai);
