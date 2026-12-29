/** An anchor from a browser that is out of space: a header its seat signs and cannot keep stops it, and reading does not. */
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Hex } from 'vaults-core/core/crypto.js';
import { governOnDevice } from 'vaults-web-shared/company-change-on-device.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { recordsHeldHere } from 'vaults-web-shared/records-held-here.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { recordsHere } from 'vaults-web-shared/testing/records-here.js';
import { treeKeptHere } from 'vaults-web-shared/tree-kept-in-the-browser.js';
import { expect, it } from 'vitest';

import {
  aCompanyWhoseSignersChange,
  ADA,
  anchorDoorsOf,
  deviceOf,
  KEY,
  sentToTheChain
} from './a-company-whose-signers-change-on-the-chain.test-support.js';

aCompanyWhoseSignersChange();

it('sends nothing on a full disk, still reads every record there, and anchors once there is room', async () => {
  const raise = {
    viewingKey: KEY,
    change: { kind: 'threshold' as const, threshold: '2' },
    summary: 'Require 2 approvals',
    body: { newThreshold: 2 },
    stopBeforeCarry: true
  };
  await governOnDevice(deviceOf(ADA), raise);
  const browser = testBrowser();
  const tree = treeKeptHere(recordsHere(browser), () => ({ wrappingSecret: '4d'.repeat(32) as Hex }));
  await tree.headers.at('any company', 0);
  const doors = { ...anchorDoorsOf(ADA), ...tree };
  const sent = sentToTheChain.length;
  browser.fill('for-good');
  /* RED WHEN: the chain takes a header that no device holds. */
  await expect(anchorTheRecordsHere(throughAView(doors))).rejects.toMatchObject({
    nothingWasSent: true,
    message: expect.stringMatching(/out of space/u)
  });
  expect(sentToTheChain).toHaveLength(sent);
  /* RED WHEN: a header that was only checked, or a cache, stops the read when it cannot be kept. */
  expect((await recordsHeldHere(doors, { everyPending: true })).records.stopped).toBeNull();
  browser.fill('freed');
  expect((await anchorTheRecordsHere(throughAView(doors))).anchored).toBeGreaterThan(0);
}, 170_000);
