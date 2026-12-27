/**
 * A retired vault adopted again after the super admins changed is read from its state today, since its deploy is no
 * longer held by the company's committee and never will be; a first adoption still reads its deploy.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

import { createCompanyVault } from './vault-created-and-started.js';
import {
  ACCOUNT,
  builder,
  filedAlready,
  held,
  pacing,
  serviceFrom,
  startDoors,
  VAULT,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { VaultNotTheCompanys } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const RETIRED_BY = '0d'.repeat(32) as Hex;
const DEPLOY_HELD =
  "this is not a vault this company can use: a vault is held from its first transaction by the company's committee, at " +
  "the company's threshold, and this one is held by other keys, at another threshold, or was changed.";

/** The chain after the change: read as deployed, the vault is held by other keys; read as it is today, by the company's. */
const movedSince = (log: string[], today: string | null = null): VaultBuilderClient => ({
  ...builder(log),
  vaultAsDeployed: async (i: Parameters<NonNullable<VaultBuilderClient['vaultAsDeployed']>>[0]) => {
    log.push(i.again === true ? 'read who holds it today' : 'read who held it at its deploy');
    return { refusal: i.again === true ? today : DEPLOY_HELD };
  }
});

describe('A RETIRED VAULT ADOPTED AGAIN AFTER ITS SUPER ADMINS CHANGED', () => {
  it('is read as held by the committee the company holds now, and its start carries on to the end', async () => {
    const log: string[] = [];
    const done = await createCompanyVault(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...(await filedAlready()),
        account: ACCOUNT,
        service: serviceFrom([held], log),
        builder: movedSince(log),
        again: RETIRED_BY
      },
      { resume: VAULT }
    );
    /* RED WHEN: a vault adopted again is held to its deploy's committee, which no change since can match, so the money paid into it is reached by no device. */
    expect(log).toEqual([
      'read who holds it today',
      'recorded the vault',
      'read the block here',
      'read the block here',
      'read the block here'
    ]);
    expect(done).toEqual({ vault: VAULT, state: 'started' });
  });

  it('a first adoption is still read off its deploy, and a vault held today by other keys is not adopted again, in words that say what clears it', async () => {
    const log: string[] = [];
    /* RED WHEN: a first adoption stops reading who held the vault at its deploy. */
    const first = await createCompanyVault(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...startDoors(),
        account: ACCOUNT,
        service: serviceFrom([held], log),
        builder: movedSince(log)
      },
      { resume: VAULT }
    ).catch((x: unknown) => x);
    expect(first).toBeInstanceOf(VaultNotTheCompanys);
    const today =
      "this is not a vault this company can use: it is held now by other keys, or at another threshold, than your company's super admins hold. " +
      'Have the super admins make their change again, which moves every vault the company holds or retired, then adopt it again.';
    const e = await createCompanyVault(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...startDoors(),
        account: ACCOUNT,
        service: serviceFrom([held], log),
        builder: movedSince(log, today),
        again: RETIRED_BY
      },
      { resume: VAULT }
    ).catch((x: unknown) => x);
    /* RED WHEN: a vault adopted again and held today by other keys is carried on, or is told to be replaced by a new vault, which leaves its money where it is. */
    expect(e).toBeInstanceOf(VaultNotTheCompanys);
    expect(e instanceof Error ? e.message : e).toBe(`${today} Nothing was sent.`);
  });
});
