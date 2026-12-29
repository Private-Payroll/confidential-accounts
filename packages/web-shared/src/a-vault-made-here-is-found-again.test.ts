/** A vault this device made is kept before anybody is asked to pay for it and found again by a later press, so none is
 * made twice without the person being told of the first. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { INTENT_LIFETIME_MS, LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { openVaultInfo } from 'vaults-core/midnight/vault-info-record.js';
import { describe, expect, it } from 'vitest';

import type { CallKept } from './hand-over.js';
import { RecordNotReadHere } from './in-flight-on-this-device.js';
import { recordsHere } from './testing/records-here.js';
import { makingInMemory, vaultsMadeInMemory } from './testing/vaults-made-in-memory.js';
import { createCompanyVault } from './vault-created-and-started.js';
import type { VaultMadeHere } from './vault-made-here.js';
import {
  ACCOUNT,
  builder,
  chains,
  CURRENT_CHAIN,
  held,
  pacing,
  serviceFrom,
  startDoors,
  THE_CHAINS_TIME,
  view,
  walletKey,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { SAID, VaultLeftUnfinished, VaultNotTheCompanys, VaultStartOwed } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const NOTHING_SENT = { nothingWasSent: true as const };
const SLOT = String(ACCOUNT).toLowerCase() as Hex;
const addressOf = (n: number): Hex => (n + 1).toString(16).padStart(2, '0').repeat(32) as Hex;
const PAYROLL = { name: 'Payroll', description: 'Pays the team.' };
const SAVINGS = { name: 'Savings', description: '' };

/** A vault the account shows adopted, nothing of its start open. */
const adoptedAndNoMore = () => ({
  adopted: true,
  retired: false,
  removals: 0,
  adoption: {
    proposal: 'a1'.repeat(32),
    payload: 'a2'.repeat(32),
    named: 'a3'.repeat(32),
    salt: 'a4'.repeat(32),
    open: false,
    approvals: 0,
    needed: 1,
    stale: false,
    approvedHere: false
  }
});

/** One device and the chain it reads: each vault built gets an address of its own, and each press is a new window. */
const aDevice = () => {
  const kept = recordsHere();
  const log: string[] = [];
  const at = {
    time: THE_CHAINS_TIME,
    /* The vaults the chain shows. */
    shown: new Set<string>(),
    timeUnread: false,
    vaultUnread: false,
    /* What the network does with a deploy: takes and shows it, takes it and loses the answer, or refuses it at its door. */
    network: 'takes' as 'takes' | 'loses-the-answer' | 'loses-it-all' | 'refuses',
    payer: 'none' as 'none' | 'adds-a-fee' | 'says-no',
    adoption: 'stops' as 'stops' | 'raised' | 'adopted',
    notBornHeld: null as string | null,
    /* Vaults made to be held by super admins the company has changed since. */
    madeForEarlier: new Set<string>(),
    deployUnread: false,
    superAdmin: walletKey(0x11),
    serviceRefuses: false,
    storeRefuses: false,
    keptUnread: false,
    /* The vaults the account shows adopted, those of them started, and the proposals it holds open. */
    adopted: [] as string[],
    started: new Set<string>(),
    openRounds: [] as string[],
    accountUnread: false
  };
  const handed: (CallKept | undefined)[] = [];
  const built: Hex[] = [];
  const standingsAsked: string[] = [];
  const records = () => {
    const inMemory = vaultsMadeInMemory(kept);
    return {
      ...inMemory,
      get: async (slot: Hex) => {
        if (at.keptUnread) throw new RecordNotReadHere('vault-made', null);
        return inMemory.get(slot);
      },
      claim: async (slot: Hex, r: VaultMadeHere) => {
        if (at.storeRefuses) throw new Error('this browser keeps nothing here');
        return inMemory.claim(slot, r);
      }
    };
  };
  const names: { readonly id: string; readonly name: string }[] = [];
  /* The company's proposals, the same at every press. */
  const doors = startDoors();
  const filed = new Map<string, SealedCompanyRecord>();
  const press = async (asked: Parameters<typeof createCompanyVault>[1] = { info: PAYROLL }) => {
    const service = serviceFrom([held], log, {
      made: async (vault) => {
        log.push(`recorded ${vault.slice(0, 2)}`);
        if (at.serviceRefuses) throw new Error('the service is down');
      }
    });
    chains.set(CURRENT_CHAIN, async (vault) => {
      if (at.vaultUnread) throw new Error('the indexer did not answer');
      return at.shown.has(vault) ? { ...held, vault, started: at.started.has(vault) } : view({ vault, onChain: false });
    });
    const b: VaultBuilderClient = {
      ...builder([]),
      bornHeldVault: async () => {
        const vault = addressOf(built.length);
        built.push(vault);
        log.push(`built ${vault.slice(0, 2)}`);
        return { vault, tx: `tx-${built.length}`, landsBy: at.time + INTENT_LIFETIME_MS };
      },
      vaultAsDeployed: async ({ vault, holders }) => {
        if (at.deployUnread) throw new Error('the indexer did not answer');
        const changed = holders !== 'at-its-deploy' && at.madeForEarlier.has(vault);
        return { refusal: changed ? 'held first by super admins since changed. Nothing was sent.' : at.notBornHeld };
      },
      startStanding: async ({ vault }) => {
        standingsAsked.push(vault);
        if (at.adopted.includes(vault))
          return { standing: { ...adoptedAndNoMore(), everStarted: at.started.has(vault) } };
        if (at.adoption === 'stops') throw new Error('the start goes no further in this test');
        return {
          standing: {
            adopted: false,
            retired: false,
            everStarted: false,
            removals: 0,
            adoption: {
              proposal: 'a1'.repeat(32),
              payload: 'a2'.repeat(32),
              named: 'a3'.repeat(32),
              salt: 'a4'.repeat(32),
              open: true,
              approvals: 1,
              needed: 2,
              stale: false,
              approvedHere: true
            }
          }
        };
      }
    };
    return createCompanyVault(
      {
        ...pacing,
        ...walletReadsTheVault,
        ...doors,
        onChain: async (v) => {
          const { holders } = await walletReadsTheVault.onChain(v);
          return {
            holders: { ...holders, committee: [{ tag: 'schnorr', value: at.superAdmin }], adoptedVaults: at.adopted }
          };
        },
        account: ACCOUNT,
        service,
        builder: b,
        chainTime: async () => {
          if (at.timeUnread) throw new Error('the indexer did not answer');
          return at.time;
        },
        making: makingInMemory(
          {
            account: () => ACCOUNT,
            startingLedgerOf: () => {
              throw new Error('not read here');
            },
            openRounds: async () => {
              if (at.accountUnread) throw new Error('the indexer did not answer');
              return at.openRounds;
            }
          },
          records()
        ),
        vaultInfo: {
          get: async (_kind, vault) => filed.get(vault) ?? null,
          served: async () => null,
          put: async (rec) => {
            names.push({ id: rec.id, name: openVaultInfo(rec, '44'.repeat(32) as Hex).name });
            filed.set(rec.id, rec);
          }
        },
        handOver: {
          path: 'chain',
          toChain: async (tx, call, k) => {
            if (call.kind !== 'vault-deploy') throw new Error(`this test's chain expects no ${call.circuit}`);
            handed.push(k);
            const asKept = await records().get(SLOT);
            log.push(`sent ${tx}${asKept?.transaction === tx ? '' : ', which this device had not kept'}`);
            if (at.payer !== 'none' && k?.payerNotAsked === undefined) {
              await k?.feeAdded(null);
              if (at.payer === 'says-no') await k?.payerSaidNo(at.time + 60_000);
            }
            if (at.network === 'refuses') throw Object.assign(new Error('refused at the door'), NOTHING_SENT);
            if (at.network === 'loses-it-all') throw new Error('the node did not answer');
            at.shown.add(call.contract);
            if (at.network === 'loses-the-answer') throw new Error('the node did not answer');
          }
        }
      },
      asked
    ).then(
      (done) => done,
      (e: unknown) => e
    );
  };
  return {
    at,
    log,
    handed,
    built,
    standingsAsked,
    names,
    filed,
    press,
    kept: () => vaultsMadeInMemory(kept).get(SLOT)
  };
};

const sentIn = (log: readonly string[]): string[] => log.filter((l) => l.startsWith('sent'));

describe('A NEW VAULT IS KEPT ON THIS DEVICE BEFORE ANYBODY IS ASKED TO PAY FOR IT', () => {
  it('the vault, its very bytes, its end and its name are kept before the send, and a device that keeps nothing sends nothing', async () => {
    const d = aDevice();
    await d.press();
    /* RED WHEN: the deploy leaves before this device wrote down which vault it makes. */
    expect(sentIn(d.log)).toEqual(['sent tx-1']);
    expect(await d.kept()).toMatchObject({
      vault: addressOf(0),
      transaction: 'tx-1',
      landsBy: d.at.time + INTENT_LIFETIME_MS,
      ...PAYROLL
    });
    const none = aDevice();
    none.at.storeRefuses = true;
    /* RED WHEN: a vault this device could not write down is sent all the same. */
    expect(await none.press()).toMatchObject({ name: 'VaultNotBuilt', code: 'not-kept-here', ...NOTHING_SENT });
    expect(sentIn(none.log)).toEqual([]);
  });

  it('a send refused before anything left lets the record go; one a payer was asked for, or whose answer was lost, keeps it', async () => {
    const refused = aDevice();
    refused.at.network = 'refuses';
    /* RED WHEN: a refusal that sent nothing is told as a vault to finish, or leaves a record of a vault never sent. */
    expect(await refused.press()).toMatchObject({ message: 'refused at the door', ...NOTHING_SENT });
    expect(await refused.kept()).toBeNull();
    for (const over of [
      { network: 'refuses', payer: 'adds-a-fee' },
      { network: 'loses-it-all', payer: 'none' }
    ] as const) {
      const d = aDevice();
      Object.assign(d.at, over);
      const e = await d.press();
      /* RED WHEN: a deploy that may still land is told as not sent, or its record is let go. */
      expect(e).toBeInstanceOf(VaultStartOwed);
      expect(e).toMatchObject({ vault: addressOf(0) });
      expect(await d.kept()).toMatchObject({ vault: addressOf(0) });
    }
  });
});

describe('A LATER PRESS FINDS THE VAULT MADE EARLIER', () => {
  it('an answer lost while the chain shows the vault goes on with it in the same press', async () => {
    const d = aDevice();
    d.at.network = 'loses-the-answer';
    d.at.adoption = 'raised';
    /* RED WHEN: a lost answer stops a press whose vault the chain already shows. */
    expect(await d.press()).toMatchObject({ vault: addressOf(0), state: 'awaiting-approvals' });
  });

  it('one the chain shows is carried on, said to the person, and nothing is built or sent', async () => {
    const d = aDevice();
    await d.press();
    d.at.adoption = 'raised';
    const again = await d.press();
    /* RED WHEN: Create pressed again makes a second vault while the first is on the chain and not adopted. */
    expect(d.built).toHaveLength(1);
    expect(sentIn(d.log)).toHaveLength(1);
    /* RED WHEN: the person is not told that this is the vault of the earlier press. */
    expect(again).toMatchObject({ vault: addressOf(0), saidCodes: [SAID.carriedOn] });
  });

  it('one not shown that may still land has its same bytes sent again, and the send is told they may have gone before', async () => {
    const d = aDevice();
    d.at.network = 'loses-it-all';
    await d.press();
    d.at.time += INTENT_LIFETIME_MS + LANDS_BY_MARGIN_MS;
    d.at.network = 'takes';
    await d.press();
    /* RED WHEN: a second vault is built while the first may still land, up to a block past its end and the margin. */
    expect(d.built).toHaveLength(1);
    expect(sentIn(d.log)).toEqual(['sent tx-1', 'sent tx-1']);
    expect(d.handed.map((k) => k?.heldBefore)).toEqual([false, true]);
  });

  it('a payer asked before is not asked again while its fee may land, nor before the time it named', async () => {
    for (const [payer, clearedAfter] of [
      ['adds-a-fee', 21 * 60_000],
      ['says-no', 61_000]
    ] as const) {
      const d = aDevice();
      Object.assign(d.at, { payer, network: 'loses-it-all' });
      await d.press();
      await d.press();
      d.at.time += clearedAfter;
      await d.press();
      /* RED WHEN: a second fee is asked for the same vault while the first may still be used, or never again after. */
      expect(d.handed.map((k) => k?.payerNotAsked !== undefined)).toEqual([false, true, false]);
    }
  });

  it('one no block shows by its end never landed: Create makes a new one, and finishing it says so', async () => {
    const d = aDevice();
    d.at.network = 'loses-it-all';
    await d.press();
    d.at.time += INTENT_LIFETIME_MS + LANDS_BY_MARGIN_MS + 1;
    /* RED WHEN: a vault that never landed is waited for again. */
    expect(await d.press({ resume: addressOf(0) })).toMatchObject({ code: 'never-landed', ...NOTHING_SENT });
    d.at.network = 'takes';
    await d.press(undefined);
    expect(sentIn(d.log)).toEqual(['sent tx-1', 'sent tx-2']);
    expect(await d.kept()).toMatchObject({ vault: addressOf(1) });
  });

  it('a chain, or its time, that is not read makes nothing and keeps the record: not found is never never-happened', async () => {
    for (const unread of ['timeUnread', 'vaultUnread'] as const) {
      const d = aDevice();
      d.at.network = 'loses-it-all';
      await d.press();
      d.at.time += 10 * INTENT_LIFETIME_MS;
      d.at[unread] = true;
      const e = await d.press();
      /* RED WHEN: a read that failed is taken as a vault that never landed, and a second one is made. */
      expect(e, unread).toBeInstanceOf(VaultStartOwed);
      expect(e, unread).toMatchObject({ vault: addressOf(0), stoppedAt: 'chain-unread', ...NOTHING_SENT });
      expect(d.built, unread).toHaveLength(1);
      expect(await d.kept(), unread).toMatchObject({ vault: addressOf(0) });
    }
  });
});

describe('ANOTHER VAULT IS ASKED FOR WHILE ONE IS NOT FINISHED', () => {
  it('the person is told which one waits and nothing is made; making the new one as well is their word', async () => {
    const d = aDevice();
    await d.press();
    const told = await d.press({ info: SAVINGS });
    /* RED WHEN: the earlier vault is taken for the one asked for now, or the new one is made without a word of it. */
    expect(told).toBeInstanceOf(VaultLeftUnfinished);
    expect(told).toMatchObject({
      vault: addressOf(0),
      called: 'Payroll',
      stoppedAt: 'left-unfinished',
      ...NOTHING_SENT
    });
    /* RED WHEN: naming some other vault as the one to leave is taken as an answer about this one. */
    expect(await d.press({ info: SAVINGS, beside: 'ee'.repeat(32) as Hex })).toBeInstanceOf(VaultLeftUnfinished);
    expect(d.built).toHaveLength(1);
    await d.press({ info: SAVINGS, beside: addressOf(0) });
    expect(sentIn(d.log)).toEqual(['sent tx-1', 'sent tx-2']);
    expect(d.names).toEqual([
      { id: addressOf(0), name: 'Payroll' },
      { id: addressOf(1), name: 'Savings' }
    ]);
    expect(await d.kept()).toMatchObject({ vault: addressOf(1), name: 'Savings' });
  });

  it('finishing the earlier one files the name it was made with, never the one typed for another', async () => {
    const d = aDevice();
    await d.press();
    /* The service lost the name filed at the first press. */
    d.names.length = 0;
    d.filed.clear();
    await d.press({ resume: addressOf(0), info: SAVINGS });
    /* RED WHEN: the first vault is renamed into the second. */
    expect(d.names).toEqual([{ id: addressOf(0), name: 'Payroll' }]);
  });

  it('a second one whose send never left puts the record of the first back', async () => {
    const d = aDevice();
    await d.press();
    d.at.network = 'refuses';
    await d.press({ info: SAVINGS, beside: addressOf(0) });
    /* RED WHEN: a refused second vault costs this device its record of the first. */
    expect(await d.kept()).toMatchObject({ vault: addressOf(0), name: 'Payroll' });
  });
});

describe('WHEN THE RECORD OF A VAULT MADE HERE GOES', () => {
  it("never on the service's word, and once the chain shows its adoption raised", async () => {
    const d = aDevice();
    await d.press();
    expect(d.log).toContain('recorded 01');
    /* RED WHEN: a service that says it recorded the vault, and then hides it, leaves the person with no trace of it. */
    expect(await d.kept()).toMatchObject({ vault: addressOf(0) });
    d.at.adoption = 'raised';
    await d.press();
    /* RED WHEN: the record outlives the proposal that names the vault, so a second vault is never made in peace. */
    expect(await d.kept()).toBeNull();
  });

  it('a vault that cannot be used is said once, and the next press makes another', async () => {
    const moved = aDevice();
    moved.at.network = 'loses-it-all';
    await moved.press();
    moved.at.superAdmin = walletKey(0x22);
    moved.at.network = 'takes';
    /* RED WHEN: a vault made for super admins the company no longer has is sent, or dropped with nothing said. */
    expect(await moved.press()).toBeInstanceOf(VaultNotTheCompanys);
    expect(sentIn(moved.log)).toEqual(['sent tx-1']);
    await moved.press();
    expect(sentIn(moved.log)).toEqual(['sent tx-1', 'sent tx-2']);

    const other = aDevice();
    other.at.notBornHeld = 'this is not a vault this company can use: it is held by other keys. Nothing was sent.';
    expect(await other.press()).toBeInstanceOf(VaultNotTheCompanys);
    other.at.notBornHeld = null;
    await other.press();
    /* RED WHEN: a vault read as not the company's is carried on at every later press, so none is ever made. */
    expect(sentIn(other.log)).toEqual(['sent tx-1', 'sent tx-2']);
  });
});

describe('THE SERVICE IS ASKED TO RECORD THE VAULT, AND NOTHING WAITS FOR IT', () => {
  it('a service that refuses is asked again after the adoption, said to the person, and stops nothing', async () => {
    const d = aDevice();
    d.at.adoption = 'raised';
    d.at.serviceRefuses = true;
    const done = await d.press();
    /* RED WHEN: a service that will not record a vault stops the wallet from setting it up, or is passed over in silence. */
    expect(done).toMatchObject({ state: 'awaiting-approvals', saidCodes: [SAID.notListed] });
    expect(d.log.filter((l) => l.startsWith('recorded'))).toHaveLength(2);
  });
});

describe('BEFORE A VAULT IS BUILT, THE CHAIN IS ASKED WHETHER ANOTHER IS NOT FINISHED', () => {
  const EARLIER = 'e1'.repeat(32);
  const OTHER = 'e2'.repeat(32);

  it('one adopted and never started is told in a browser that never made it, and the new one is made only on their word', async () => {
    const fresh = aDevice();
    fresh.at.adopted = [EARLIER];
    const told = await fresh.press();
    /* RED WHEN: a browser that keeps no record of the first builds and pays for a second vault without a word. */
    expect(told).toBeInstanceOf(VaultLeftUnfinished);
    expect(told).toMatchObject({ vault: EARLIER, also: [], ...NOTHING_SENT });
    expect(fresh.built).toEqual([]);
    /* RED WHEN: a second vault can never be made while the first waits. */
    await fresh.press({ info: PAYROLL, beside: EARLIER as Hex });
    expect(sentIn(fresh.log)).toEqual(['sent tx-1']);
  });

  it('one this device made and let go once it was adopted is told all the same, under the same name', async () => {
    const d = aDevice();
    await d.press();
    d.at.adoption = 'raised';
    await d.press();
    expect(await d.kept()).toBeNull();
    d.at.adopted = [addressOf(0)];
    /* RED WHEN: Create pressed again after the adoption makes a second vault of the same name at once. */
    expect(await d.press()).toMatchObject({ name: 'VaultLeftUnfinished', vault: addressOf(0), called: 'Payroll' });
    expect(d.built).toHaveLength(1);
  });

  it('one whose adoption is raised and still open is told, from the proposal the account holds', async () => {
    const d = aDevice();
    d.at.adoption = 'raised';
    await d.press();
    d.at.openRounds = ['a1'.repeat(32)];
    /* RED WHEN: a vault waiting for the other signers' approvals is not told, and a second one is built beside it. */
    expect(await d.press({ info: SAVINGS })).toMatchObject({ vault: addressOf(0), called: 'Payroll' });
    expect(d.built).toHaveLength(1);
  });

  it('a record of one that cannot be read is told as a look that failed, and is no stop once the person goes on', async () => {
    const d = aDevice();
    d.at.keptUnread = true;
    /* RED WHEN: it is read as no vault made, and a second one is built that nobody was told of. */
    expect(await d.press({ info: PAYROLL })).toMatchObject({
      name: 'VaultsNotLookedAt',
      account: SLOT,
      ...NOTHING_SENT
    });
    expect(d.built).toHaveLength(0);
    /* RED WHEN: a record nobody can read stops every vault made from this browser, for ever. */
    await d.press({ info: PAYROLL, beside: SLOT });
    expect(d.built).toHaveLength(1);
  });

  it('a record of one that cannot be read does not stop the finishing of a vault the press names', async () => {
    const d = aDevice();
    d.at.keptUnread = true;
    d.at.shown.add(OTHER);
    /* RED WHEN: the press is refused for a record it needs nothing from, and the only way left makes one vault more. */
    expect(await d.press({ resume: OTHER as Hex })).not.toMatchObject({ name: 'VaultsNotLookedAt' });
    expect(d.standingsAsked).toEqual([OTHER]);
    expect(d.built).toHaveLength(0);
  });

  it('several are all told, and a yes to one of them is a yes to making another beside them', async () => {
    const d = aDevice();
    d.at.adopted = [OTHER, EARLIER];
    /* RED WHEN: only one of the unfinished vaults is named. */
    expect(await d.press()).toMatchObject({ vault: EARLIER, also: [null] });
    await d.press({ info: PAYROLL, beside: OTHER as Hex });
    expect(sentIn(d.log)).toEqual(['sent tx-1']);
  });

  it('one other keys held first is no vault to finish, and one that cannot be told apart is still named', async () => {
    const d = aDevice();
    d.at.adopted = [EARLIER];
    d.at.notBornHeld = 'this is not a vault this company can use: it is held by other keys. Nothing was sent.';
    await d.press();
    /* RED WHEN: a vault finishing always refuses is told as one to finish, before every new vault. */
    expect(d.built).toHaveLength(1);
    const unread = aDevice();
    unread.at.adopted = [EARLIER];
    unread.at.deployUnread = true;
    /* RED WHEN: a deploy that was not read is taken as other keys', and a second vault is built without a word. */
    expect(await unread.press()).toMatchObject({ name: 'VaultLeftUnfinished', vault: EARLIER });
  });

  it('one made for super admins the company has changed since can never be finished, so it is not told as one to finish', async () => {
    const d = aDevice();
    d.at.adopted = [EARLIER];
    d.at.madeForEarlier.add(EARLIER);
    await d.press();
    /* RED WHEN: Create offers to finish a vault that finishing always refuses. */
    expect(d.built).toHaveLength(1);
    const opened = aDevice();
    opened.at.adoption = 'raised';
    await opened.press();
    opened.at.openRounds = ['a1'.repeat(32)];
    opened.at.madeForEarlier.add(addressOf(0));
    /* RED WHEN: one whose adoption is still open is offered though no signer can carry it out. */
    await opened.press({ info: SAVINGS });
    expect(opened.built).toHaveLength(2);
    const mine = aDevice();
    await mine.press();
    mine.at.superAdmin = walletKey(0x22);
    await mine.press({ info: SAVINGS });
    /* RED WHEN: the one this device made for them is offered to finish. */
    expect(mine.built).toHaveLength(2);
  });

  it('two of one name are told apart by how their addresses end', () => {
    const told = new VaultLeftUnfinished(
      EARLIER as Hex,
      'Payroll',
      ['Payroll', 'Savings', null],
      [OTHER as Hex, 'e3'.repeat(32) as Hex, 'e4'.repeat(32) as Hex]
    );
    /* RED WHEN: two vaults of one name are named the same, so nobody can say which one waits. */
    expect(told.names).toEqual([
      '"Payroll" (its address ends in e1e1e1)',
      '"Payroll" (its address ends in e2e2e2)',
      '"Savings"'
    ]);
    expect(told.message).toContain('one without a name');
  });

  it('one that was started asks nothing', async () => {
    const d = aDevice();
    d.at.adopted = [EARLIER];
    d.at.started.add(EARLIER);
    await d.press();
    /* RED WHEN: a company with a working vault is asked about it at every new one. */
    expect(sentIn(d.log)).toEqual(['sent tx-1']);
  });

  it('a look that could not be finished makes nothing until the person says to go on, and never stops them for good', async () => {
    for (const over of [{ accountUnread: true }, { openRounds: ['a9'.repeat(32)] }]) {
      const d = aDevice();
      Object.assign(d.at, over);
      /* RED WHEN: a look that failed, or a proposal kept from this device, is taken as no vault waiting. */
      expect(await d.press()).toMatchObject({
        name: 'VaultsNotLookedAt',
        stoppedAt: 'others-not-read',
        ...NOTHING_SENT
      });
      expect(d.built).toEqual([]);
      await d.press({ info: PAYROLL, beside: SLOT });
      /* RED WHEN: our service, by keeping one old proposal back, stops a company from ever making another vault. */
      expect(d.built).toHaveLength(1);
    }
  });

  it('one part that cannot be read hides no vault another part found, and a going on past the look is no yes to that one', async () => {
    const d = aDevice();
    d.at.openRounds = ['a9'.repeat(32)];
    d.at.adopted = [EARLIER];
    /* RED WHEN: a proposal that cannot be read hides a vault the chain shows waiting. */
    expect(await d.press()).toMatchObject({ name: 'VaultLeftUnfinished', vault: EARLIER });
    expect(await d.press({ info: PAYROLL, beside: SLOT })).toMatchObject({ name: 'VaultLeftUnfinished' });
    expect(d.built).toEqual([]);
  });

  it('the vaults the one read of them all shows started are asked nothing more', async () => {
    const d = aDevice();
    d.at.adopted = [EARLIER, OTHER];
    for (const v of [EARLIER, OTHER]) for (const at of [d.at.shown, d.at.started]) at.add(v);
    await d.press();
    /* RED WHEN: each vault of a company is read on its own before every new one. */
    expect(d.standingsAsked.filter((v) => v === EARLIER || v === OTHER)).toEqual([]);
    expect(d.built).toHaveLength(1);
  });
});
