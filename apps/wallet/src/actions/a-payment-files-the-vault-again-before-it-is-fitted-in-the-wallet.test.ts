import type * as DeviceVaultHoldingsModule from 'vaults-web-shared/device-vault-holdings.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import { coinsKeptOnThisDevice } from 'vaults-web-shared/vault-coins-kept-here.js';
import type * as VaultNotesHereModule from 'vaults-web-shared/vault-notes-here.js';
import { describe, expect, it, vi } from 'vitest';

import {
  aCompanyOfOneSeat,
  aDirectoryWith,
  aOneOffPaymentReach,
  aStepContext,
  intent,
  judgesServing
} from './a-company-reach.test-support.js';

/*
 * A one-off payment files the vault's pool again, on this seat and the coins this wallet kept, before it is fitted.
 * The holdings reader and the rebuild stand in here; the doors are the wallet's own.
 */

const t = vi.hoisted(() => ({
  holdings: null as null | Parameters<typeof DeviceVaultHoldingsModule.deviceVaultHoldings>[0],
  rebuilt: [] as { doors: Parameters<typeof VaultNotesHereModule.vaultNotesHere>[0]; vault: string }[],
  notes: {
    of: 'filed',
    notes: [{ nonce: '0a'.repeat(32), token: '9b'.repeat(32), value: 5n }],
    said: [],
    unexplained: 0,
    leaver: ['a change a seat that left kept is in no pool it filed']
  } as Awaited<ReturnType<typeof VaultNotesHereModule.vaultNotesHere>>
}));
vi.mock('vaults-web-shared/device-vault-holdings.js', async (real) => {
  const holdings = await real<typeof DeviceVaultHoldingsModule>();
  return {
    ...holdings,
    deviceVaultHoldings: (doors: Parameters<typeof DeviceVaultHoldingsModule.deviceVaultHoldings>[0]) => {
      t.holdings = doors;
      return holdings.deviceVaultHoldings(doors);
    }
  };
});
vi.mock('vaults-web-shared/vault-notes-here.js', async (real) => ({
  ...(await real<typeof VaultNotesHereModule>()),
  vaultNotesHere: async (doors: Parameters<typeof VaultNotesHereModule.vaultNotesHere>[0], vault: string) => {
    t.rebuilt.push({ doors, vault });
    return t.notes;
  }
}));

const { pureCircuits, companyRecordsFor } = await import('./company-records-in-the-wallet.js');
const { raiseDoorsFor } = await import('./one-off-payment-doors.js');

const VAULT = 'd1'.repeat(32);
const directory = await aDirectoryWith('acc_1', []);
const COIN = { nonce: '0c'.repeat(32), token: '0d'.repeat(32), value: '7' };

describe("a one-off payment's holdings are read with a door that files the vault again", () => {
  it('files the pool again on this seat and the kept coins, and hands back the notes and what a seat that left filed', async () => {
    const r = aCompanyOfOneSeat({
      judges: judgesServing({
        directoryHereFor: () => async () => directory,
        filingJudgeFor: () => async () => () => null,
        leavesFor: () => async () => []
      })
    });
    const reach = aOneOffPaymentReach();
    const pure = await pureCircuits();
    const ctx = aStepContext({
      intent: intent('one-off-payment', {}),
      steps: 4,
      keys: { accounts: {} },
      tell: () => undefined
    });
    raiseDoorsFor(ctx, r, reach, companyRecordsFor(r, {}, pure), pure);
    const filedAgain = (): Promise<unknown> => t.holdings!.fileAgain!(VAULT, async () => true);
    /* RED WHEN: a payment's read of the vault has no door to file it again, so it is refused until a balance read comes first. */
    expect(typeof t.holdings?.fileAgain).toBe('function');
    const filed = await filedAgain();
    expect(t.rebuilt.map((x) => x.vault)).toEqual([VAULT]);
    /* RED WHEN: the pool is filed again without this seat or without the coins this wallet kept, so a deposit only it knows is lost. */
    expect(typeof t.rebuilt[0]!.doors.seatHere).toBe('function');
    await coinsKeptOnThisDevice(r.onDevice, openerFrom(r.companyKey)).keep(VAULT, [COIN]);
    expect((await t.rebuilt[0]!.doors.kept!.coins(VAULT)).coins).toEqual([COIN]);
    /* RED WHEN: what a seat that left filed is held against a payment the same call's rebuild has already filed again. */
    expect(filed).toEqual({
      answer: 'the-newest',
      said: [],
      notes: 'notes' in t.notes ? t.notes.notes : undefined
    });
    t.notes = {
      of: 'not-filed',
      notes: [],
      unexplained: 1,
      said: ['the vault could not be filed again'],
      leaver: ['a change a seat that left kept is in no pool it filed']
    };
    /* RED WHEN: a re-file that failed is not named, so the payment is refused for a pool that claims too much and not for why. */
    expect(await filedAgain()).toEqual({
      answer: 'the-newest',
      said: ['a change a seat that left kept is in no pool it filed', 'the vault could not be filed again'],
      notes: []
    });
    t.notes = { of: 'not-read', said: ['the chain was not read'] };
    /* RED WHEN: a vault the rebuild could not read is answered with notes, which would be counted as money the vault holds, or not said. */
    expect(await filedAgain()).toEqual({ answer: 'the-newest', said: ['the chain was not read'] });
  });
});
