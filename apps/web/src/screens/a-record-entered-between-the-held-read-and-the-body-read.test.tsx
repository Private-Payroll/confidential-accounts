// @vitest-environment jsdom
/* A seat enters a newer version of a record between the page's held read and its body read: the page judges it once more over a fresh held read, and refuses a version the company's records still do not name. */
/* First, so the page's byte types are in place before any other module loads. */
import './company-harness.test-support.js';

import type { Hex } from 'vaults-core/core/crypto.js';
import { storeReachOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { fileVaultInfoHere } from 'vaults-web-shared/vault-info-filed-here.js';
import { vaultInfoRecordsFor } from 'vaults-web-shared/vault-info-records-filed.js';
import { judgeIn } from 'vaults-web-shared/vault-page-doors.js';
import { describe, expect, it } from 'vitest';

import {
  ADA,
  CO,
  directoryOf,
  fileDatabaseOwner,
  KEY,
  sendAs
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
/* The service's test supports type a request by the signed-in person; this file's typecheck does not reach them otherwise. */
import type {} from '../../../../src/server/signed-in-request.js';
import { aCompanyOf, beforeTheCall, openScreen } from './company-harness.test-support.js';
import { readsOf } from './screen-counts.test-support.js';

const company = aCompanyOf({ people: 2, vendors: 1, vaults: 3, proposals: 1 });
const FOUNDER = company.seats()[0]!.person;
const VAULT_NAMES = `/api/accounts/${company.fields.record}/records/read`;

/* The versions of each vault's name that this file has filed: a vault's name starts at version 1, and each filing here is made over the version before it. */
const filed = new Map<number, number>();
/* The founding seat names a vault again as the product files it, over the version this file last filed for it: entered in the company's records or, when `enters` is false, its entry lost. */
const named = (name: string, enters: boolean, which: number) => async (): Promise<void> => {
  const over = filed.get(which) ?? 1;
  filed.set(which, over + 1);
  await fileVaultInfoHere(
    {
      accountId: CO,
      companyKeys: KEY,
      signingSecret: ADA.signingSecret as Hex,
      directory: directoryOf(ADA),
      entered: ADA.entered,
      records: vaultInfoRecordsFor(
        CO,
        ADA.signingSecret as Hex,
        async (asked) => judgeIn(await directoryOf(ADA)(asked)),
        storeReachOver((path, init) => sendAs(ADA.person)(path, init), CO)
      )
    },
    { vault: company.vaults()[which]!, name, description: '', over }
  );
  if (!enters)
    await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`company:vault-info:${company.vaults()[which]!}`} AND version = ${over + 1}`;
};
/* What `after` read that `before` did not, by name: a read of the company's held answer is all of these, once. */
const readMore = (
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>
): Record<string, number> =>
  Object.fromEntries(
    Object.keys({ ...before, ...after })
      .map((k) => [k, (after[k] ?? 0) - (before[k] ?? 0)] as const)
      .filter(([, n]) => n !== 0)
  );
/* The reads that make held afresh: the directory, the chain's head and the company's roster, the newest versions and what each entry is proved by. */
const HELD_ONCE_MORE = {
  'route GET /api/accounts/:record/directory': 1,
  'route POST /api/accounts/:record/manifest/newest': 1,
  'route GET /api/accounts/:record/manifest/tree/pending': 1,
  'route POST /api/accounts/:record/manifest/tree/proofs': 1,
  'indexer invitedSeats': 1,
  'onChain anchorsOnChain': 1
};

describe(
  "A VAULT'S NEW NAME, ENTERED BETWEEN THE PAGE'S HELD READ AND ITS READ OF THE NAME",
  { timeout: 150_000 },
  () => {
    it('is drawn from the new version once the page has read held afresh, and held is read afresh once for it', async () => {
      await openScreen(company, FOUNDER, 'vaults');
      const before = await openScreen(company, FOUNDER, 'vaults');
      expect(before.text).toContain('Vault 0');
      beforeTheCall('POST', VAULT_NAMES, named('Renamed vault', true, 0), 'vault-info');
      const after = await openScreen(company, FOUNDER, 'vaults');
      /* RED WHEN: a name entered after the held read is refused, where a fresh held read names it (the page's judge passes no way to read held again). */
      expect(after.text).toContain('Renamed vault');
      expect(after.text).not.toContain('Vault 0');
      /* RED WHEN: held is read afresh more than once for it, or not at all. */
      expect(readMore(readsOf(before), readsOf(after))).toEqual(HELD_ONCE_MORE);
    });

    it('is refused when the fresh held read does not name it either, and one fresh held read serves the refusals read side by side', async () => {
      await openScreen(company, FOUNDER, 'vaults');
      const before = await openScreen(company, FOUNDER, 'vaults');
      /* Two vaults' names are filed again and left unentered: both are refused in one read of the names, and one fresh held read serves both. */
      beforeTheCall(
        'POST',
        VAULT_NAMES,
        async () => {
          await named('Third name', false, 1)();
          await named('Fourth name', false, 2)();
        },
        'vault-info'
      );
      const after = await openScreen(company, FOUNDER, 'vaults');
      /* RED WHEN: a version no entry of the company's records names is drawn. */
      expect(after.text).not.toContain('Third name');
      expect(after.text).not.toContain('Fourth name');
      /* RED WHEN: the two refusals read side by side make held afresh more than once between them. */
      expect(readMore(readsOf(before), readsOf(after))).toEqual(HELD_ONCE_MORE);
    });
  }
);
