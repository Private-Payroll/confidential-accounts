import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { type WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { MemorySealedPoolStore, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { describe, expect, it } from 'vitest';

import { refusedBeforeSending, refusedForItsProof } from './hand-over.js';
import { type Kept } from './in-flight-on-this-device.js';
import {
  DEPOSIT_TIME_TO_LIVE_MS,
  type DepositInFlight,
  DepositLandedNotYetRecorded,
  DepositNotAsBuilt,
  DepositNotSent,
  DepositNotYetSeen,
  DepositRefusedOnChain,
  DepositStartedElsewhere,
  DepositStillInFlight,
  EarlierDepositEnded,
  EarlierDepositNotRecorded,
  NotAVaultAddress
} from './private-deposit-in-flight.js';
import { earlierDepositHere, earlierDepositTold, settleDepositInFlight } from './private-deposit-settled.js';
import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { recordsHere } from './testing/records-here.js';
import { coinsKeptOnThisDevice } from './vault-coins-kept-here.js';
import {
  ACCOUNT,
  ADA,
  aServiceThatLies,
  asTheLedgerReads,
  builder,
  indexerOf,
  inFlightInMemory,
  LABEL,
  NO_COINS_COMPARED,
  nothingToCheck,
  pacing,
  serviceFrom,
  theServiceNeverAsked,
  theWalletOver,
  VAULT,
  view,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { depositIntoCompanyVault } from './vault-private-deposit.js';
import { VaultNotReadHere } from './vault-start-stops.js';
import { type VaultBuilderClient, vaultBuilderOver } from './vault-worker-client.js';
import { answerVaultAsk, creatingTransactionOfNote } from './vault-worker-entry.js';
import type { VaultAsk } from './vault-worker-wire.js';

/** The person was shown how the deposit kept here ended. */
const toldOf = async ({ doors }: { readonly doors: Parameters<typeof earlierDepositTold>[0] }): Promise<void> => {
  const kept = await doors.inFlight.get(VAULT);
  if (kept === null) throw new Error('no deposit is kept here');
  await earlierDepositTold(doors, VAULT, kept.claim);
};

describe('A DEPOSIT THAT DOES NOT FINISH', () => {
  const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(5));
  const me = {
    signerId: ADA.seat,
    wrappingSecret: wrapping.secret,
    companyKey: new Uint8Array(32).fill(5),
    ownCopy: ADA.open
  };
  const MONEY = { token: 'ab'.repeat(32), value: 7n };
  const HASH = 'e1'.repeat(32);
  /* The first deposit built here, once the wallet's coins are in it. */
  const FIRST_FINISHED = `P${1}+coins`;
  /* How long the deposit built here lives, counted from the first block's time. */
  const LIVES_FOR = 60 * 60_000;
  type Coin = { nonce: string; token: string; value: string };
  /* Each commitment is over the whole coin, as the ledger's is: a coin read back with the wrong token or value matches nothing. */
  const outputOf = (c: Coin) => `out:${c.nonce}:${c.token}:${c.value}`;
  const heldOf = (c: Coin) => `held:${c.nonce}:${c.token}:${c.value}`;
  const coinsBuilt = (built: readonly Coin[], transaction: string) => {
    const coin = built[Number(/^P(\d+)/u.exec(transaction)?.[1] ?? 0) - 1];
    return coin === undefined ? [] : [{ contract: VAULT, commitment: outputOf(coin) }];
  };
  /** A chain this test moves by hand: what the vault holds, what it ever made, and each transaction's events. */
  const world = () => {
    const w = {
      notes: [] as string[],
      everCreated: [] as string[],
      events: new Map<
        string,
        {
          transactionHash: string;
          details: { tag: string; commitment?: string; contract?: string; mtIndex?: string };
        }[]
      >(),
      sent: [] as string[],
      asked: [] as string[],
      built: [] as Coin[],
      /** The newest block's own time. */
      blockTime: 1_000_000,
      sendFails: null as null | Error,
      lookups: 0,
      historyUnreadable: false
    };
    const service = serviceFrom([], w.asked, {
      chain: async () =>
        view({
          heldByCommittee: true,
          started: true,
          state: 'AAAA',
          notes: [...w.notes],
          everCreated: [...w.everCreated],
          blockTime: w.blockTime
        }),
      deposit: async (_v, tx) => {
        if (w.sendFails) throw w.sendFails;
        w.sent.push(tx);
      },
      /* The vault's own history, newest first, searched by an output's commitment. */
      createdBy: async (_v, commitment) => {
        w.lookups += 1;
        if (w.historyUnreadable) throw new Error("the indexer could not list this vault's transactions");
        for (const [hash, events] of [...w.events].reverse()) {
          if (
            events.some(
              (e) =>
                e.details.tag === 'zswapOutput' && e.details.commitment === commitment && e.details.contract === VAULT
            )
          ) {
            return { transactionHash: hash, events };
          }
        }
        return null;
      }
    });
    const b: VaultBuilderClient = {
      ...builder([]),
      deposit: async (i) => {
        w.built.push(i.coin);
        return { tx: `P${w.built.length}` };
      },
      commitments: async (i) => ({ output: outputOf(i.coin), held: heldOf(i.coin) }),
      /* The deposit built `P<n>`, and what the wallet hands back for it, call the vault's deposit and create the one coin built n-th. */
      readTransaction: async (i) => ({
        ...(await builder([]).readTransaction!(i))!,
        ...asTheLedgerReads([{ address: VAULT, entryPoint: 'deposit', segments: [1] }]),
        coinsForContracts: coinsBuilt(w.built, i.transaction),
        timeToLive: 1_000_000 + LIVES_FOR
      })
    };
    /** The chain takes the deposit of `coin` in transaction `hash`. */
    const lands = (coin: Coin, hash = HASH) => {
      w.notes.push(heldOf(coin));
      w.everCreated.push(outputOf(coin));
      w.events.set(hash, [
        {
          transactionHash: hash,
          details: { tag: 'zswapOutput', commitment: outputOf(coin), contract: VAULT, mtIndex: '4' }
        }
      ]);
    };
    return { w, service, b, lands };
  };
  const stores = () => {
    const kept = new Map<WireRecord, MemorySealedPoolStore>();
    return (r: WireRecord) => kept.get(r) ?? kept.set(r, new MemorySealedPoolStore()).get(r)!;
  };
  const setUp = async () => {
    const t = world();
    const records = stores();
    const kept = new Map<string, Kept<DepositInFlight>>();
    let now = 1_000_000;
    const doors = {
      ...pacing,
      ...walletReadsTheVault,
      service: t.service,
      indexer: indexerOf(t.service),
      me,
      myRecordsKey: 'ff'.repeat(32),
      records,
      signers: async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }],
      company: LABEL,
      account: ACCOUNT,
      builder: t.b,
      inFlight: inFlightInMemory(kept),
      ...NO_COINS_COMPARED,
      clock: () => now,
      pay: async (ask: { transaction: string }) => `${ask.transaction}+coins`,
      handOver: theWalletOver(t.service)
    };
    await openCompanyVaultPool(doors, VAULT, nothingToCheck, async () => [readerOf(ADA)]);
    const pool = new SealedNotePool(
      records('pool'),
      { signerId: ADA.seat, wrappingSecret: wrapping.secret },
      async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }]
    );
    return {
      ...t,
      doors,
      records,
      kept,
      pool,
      /** The chain's own time moves on: the one clock a deposit is judged by. */
      later: (ms: number) => {
        t.w.blockTime += ms;
      },
      /** This device's clock moves on, and the chain's does not. */
      deviceClockGains: (ms: number) => {
        now += ms;
      }
    };
  };

  /* What the wallet hands back in place of the deposit built here: each one changes the read of it, or cannot be read. */
  const theCall = { address: VAULT, entryPoint: 'deposit', segments: [1] };
  for (const [why, handedBack] of [
    ['without the coin built', () => ({ coinsForContracts: [] })],
    [
      'with the coin built twice',
      (own: { contract: string; commitment: string }) => ({ coinsForContracts: [own, own] })
    ],
    [
      'with the coin made for another vault',
      (own: { contract: string; commitment: string }) => ({
        coinsForContracts: [{ ...own, contract: 'ef'.repeat(32) }]
      })
    ],
    [
      'with a coin of another amount',
      (own: { contract: string; commitment: string }) => ({
        coinsForContracts: [{ ...own, commitment: own.commitment.replace(/:7$/u, ':8') }]
      })
    ],
    [
      'with a coin of another token',
      (own: { contract: string; commitment: string }) => ({
        coinsForContracts: [{ ...own, commitment: own.commitment.replace(MONEY.token, 'cd'.repeat(32)) }]
      })
    ],
    [
      'with the coin built made and spent again inside it',
      (own: { contract: string; commitment: string }) => ({ coinsForContracts: [{ ...own, madeAndSpent: true }] })
    ],
    [
      'with a coin for another contract beside it',
      (own: { contract: string; commitment: string }) => ({
        coinsForContracts: [own, { contract: 'ef'.repeat(32), commitment: 'e3'.repeat(32) }]
      })
    ],
    [
      'with a call more than was built',
      () => ({ calls: [theCall, { address: 'ef'.repeat(32), entryPoint: 'payout', segments: [2] }] })
    ],
    ['without the call built', () => ({ calls: [] })],
    [
      'with public money taken in',
      () => ({ publicTakes: [{ address: VAULT, entryPoint: 'deposit', colour: 'cd'.repeat(32), amount: '1' }] })
    ],
    ['with public takes that cannot be read', () => ({ publicTakes: null })],
    ['that cannot be read at all', () => null]
  ] as const) {
    it(`A DEPOSIT THE WALLET HANDS BACK ${why.toUpperCase()} IS NOT SENT, AND THIS BROWSER LETS IT GO`, async () => {
      const t = await setUp();
      const stages: string[] = [];
      const honest = t.doors.builder.readTransaction!;
      const e = await depositIntoCompanyVault(
        {
          ...t.doors,
          progress: (s: string) => {
            stages.push(s);
          },
          builder: {
            ...t.doors.builder,
            readTransaction: async (i: { transaction: string }) => {
              const read = (await honest(i))!;
              if (!i.transaction.endsWith('+coins')) return read;
              const changed = handedBack({ contract: VAULT, commitment: outputOf(t.w.built[0]!) });
              return changed === null ? null : { ...read, ...changed };
            }
          }
        },
        VAULT,
        MONEY
      ).catch((x: unknown) => x);
      /* RED WHEN: a wallet that hands back another coin, another vault, a second copy or other calls has it sent all the same. */
      expect(e, why).toBeInstanceOf(DepositNotAsBuilt);
      /* RED WHEN: the screen reads it as a deposit that may have been sent. */
      expect(e, why).toBeInstanceOf(DepositNotSent);
      expect(messageOf(e), why).toMatch(
        /^the deposit was not sent, so no money moved \(the deposit the wallet finished is not the one this device built: /
      );
      expect(t.w.sent, why).toEqual([]);
      expect(stages, why).not.toContain('sending the deposit');
      /* RED WHEN: a deposit that was never sent stays kept on its way here, and stops the next one. */
      expect(t.kept.size, why).toBe(0);
      expect((await t.pool.load(VAULT)).notes, why).toEqual([]);
      /* The next deposit, handed back as built, is sent. */
      const next = await depositIntoCompanyVault(
        {
          ...t.doors,
          pay: async (ask) => {
            t.lands(t.w.built[t.w.built.length - 1]!);
            return `${ask.transaction}+coins`;
          }
        },
        VAULT,
        { ...MONEY, value: MONEY.value + 1n }
      );
      expect(next.note.value, why).toBe(MONEY.value + 1n);
      expect(t.w.sent, why).toHaveLength(1);
    });
  }

  it("A DEPOSIT ON ITS WAY IS FOUND BY ITS OWN OUTPUT, AS THIS DEVICE READ IT AT THE WALLET'S INDEXER; THE SERVICE IS NEVER ASKED", async () => {
    const t = await setUp();
    const asked: string[] = [];
    const doors = { ...t.doors, service: aServiceThatLies(t.doors.service, asked) };
    await depositIntoCompanyVault(doors, VAULT, MONEY).catch(() => undefined);
    t.lands(t.w.built[0]!);
    const reads = t.w.lookups;
    expect(await settleDepositInFlight(doors, VAULT)).toMatchObject({ state: 'recorded', note: { createdIn: HASH } });
    /* RED WHEN: the transaction a deposit landed in is asked of the service. */
    expect(asked).toEqual([]);
    /* RED WHEN: the deposit is recorded under a transaction the vault's own history was not read for. */
    expect(t.w.lookups).toBeGreaterThan(reads);
  });

  it('A DEPOSIT THAT LANDS IS KEPT ON THIS DEVICE AS A COIN BEFORE ITS RECORD ON ITS WAY IS LET GO, SO A REBUILD HERE FINDS IT WHATEVER THE SERVICE WITHHOLDS', async () => {
    const t = await setUp();
    const kept = coinsKeptOnThisDevice(recordsHere(), {
      wrappingSecret: wrapping.secret
    });
    const doors = { ...t.doors, kept };
    await depositIntoCompanyVault(doors, VAULT, MONEY).catch(() => undefined);
    t.lands(t.w.built[0]!);
    const settled = await settleDepositInFlight(doors, VAULT);
    expect(settled).toMatchObject({ state: 'recorded' });
    /* RED WHEN: the coin of a deposit this device made is not kept here once it lands. */
    const keptNonces = (await kept.coins(VAULT)).coins.map((c) => c.nonce);
    expect(keptNonces).toHaveLength(1);
    expect(settled).toHaveProperty('note.nonce', keptNonces[0]);
    expect(t.kept.size).toBe(0);
  });

  it('one that landed since the person was asked stops another at its claim; one this press recorded itself does not', async () => {
    const t = await setUp();
    const kept = coinsKeptOnThisDevice(recordsHere(), { wrappingSecret: wrapping.secret });
    const doors = { ...t.doors, kept, coinsBefore: new Set<string>() };
    const pressed = () => depositIntoCompanyVault(doors, VAULT, MONEY).catch((e: unknown) => e);
    await pressed();
    t.lands(t.w.built[0]!);
    await earlierDepositTold(doors, VAULT, (await doors.inFlight.get(VAULT))!.claim);
    /* The first is recorded by this very press, so the one it asks for goes on and may land. */
    expect(await pressed()).toBeInstanceOf(DepositNotYetSeen);
    t.lands(t.w.built[1]!, 'ee'.repeat(32));
    await settleDepositInFlight(doors, VAULT);
    const sent = t.w.sent.length;
    /* RED WHEN: another tab's deposit that landed and was let go meanwhile leaves no trace, and the money goes in twice. */
    expect(await pressed()).toBeInstanceOf(DepositStartedElsewhere);
    expect(t.w.sent).toHaveLength(sent);
    expect(t.kept.size).toBe(0);
    /* RED WHEN: a coin the person was shown as there already stops every later deposit into the vault. */
    const coinsBefore = new Set((await kept.coins(VAULT)).coins.map((c) => c.nonce));
    const shownAll = depositIntoCompanyVault({ ...doors, coinsBefore }, VAULT, MONEY);
    await expect(shownAll).rejects.toBeInstanceOf(DepositNotYetSeen);
  });

  it('A DEPOSIT REFUSED AT THE DOOR WITH NO FEE PAYER ASKED SAYS NO MONEY MOVED, AND LEAVES NOTHING IN FLIGHT', async () => {
    const t = await setUp();
    t.w.sendFails = Object.assign(new Error('the network would not take it'), { nothingWasSent: true });
    const e = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    /* RED WHEN: a send refused before anybody held the deposit is reported as one that may still land. */
    expect(e).toBeInstanceOf(DepositNotSent);
    expect(messageOf(e)).toMatch(/^the deposit was not sent, so no money moved .*You can put money in again now\.$/);
    expect(
      t.kept.size,
      'RED WHEN: a deposit that was never sent is kept in flight, so the next one is refused for nothing'
    ).toBe(0);
    const failing = await setUp();
    const walletSaidNo = await depositIntoCompanyVault(
      {
        ...failing.doors,
        pay: async () => {
          throw new Error('the person closed the wallet');
        }
      },
      VAULT,
      MONEY
    ).catch((x) => x);
    expect(messageOf(walletSaidNo)).toMatch(/closed the wallet/);
    expect(failing.kept.size, 'RED WHEN: a deposit the wallet never finished is kept in flight').toBe(0);
  });

  it('ONCE A FEE PAYER WAS ASKED, NO REFUSAL SAYS THE DEPOSIT WAS NOT SENT: IT IS KEPT WITH ITS FINISHED BYTES, AND THE NEXT ONE IS HELD', async () => {
    const t = await setUp();
    const keptAsThePayerWasAsked: (string | undefined)[] = [];
    const e = await depositIntoCompanyVault(
      {
        ...t.doors,
        handOver: {
          path: 'chain' as const,
          toChain: async (_tx, _call, kept) => {
            keptAsThePayerWasAsked.push(...[...t.kept.values()].map((d) => d.transaction));
            await kept?.feeAdded(null);
            throw Object.assign(new Error('the person said no to their own DUST'), { nothingWasSent: true });
          }
        }
      },
      VAULT,
      MONEY
    ).catch((x: unknown) => x);
    /* RED WHEN: a payer that held the deposit and refused, then a person who said no, is told as a deposit not sent. */
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    expect(messageOf(e)).toMatch(/^the deposit may have been sent.*Do not put the same money in again/u);
    /* RED WHEN: the finished deposit is not on its record when a payer first holds it, so a closed wallet loses it. */
    expect(keptAsThePayerWasAsked).toEqual([FIRST_FINISHED]);
    expect(t.kept.size).toBe(1);
    await expect(depositIntoCompanyVault(t.doors, VAULT, MONEY)).rejects.toBeInstanceOf(DepositStillInFlight);
    expect(t.w.built, 'a second deposit was built').toHaveLength(1);
  });

  it('A DEPOSIT WHOSE PROOF THE NETWORK DOES NOT TAKE IS LET GO THOUGH A PAYER HELD IT, AND ANOTHER IS MADE AT ONCE', async () => {
    const t = await setUp();
    const badProof = async (_tx: string, _call: unknown, kept?: { feeAdded: (until: null) => Promise<void> }) => {
      await kept?.feeAdded(null);
      throw refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid')));
    };
    const doors = { ...t.doors, handOver: { path: 'chain' as const, toChain: badProof } };
    const e = await depositIntoCompanyVault(doors, VAULT, MONEY).catch((x: unknown) => x);
    /* RED WHEN: money that never left is told as on its way, and its coins are held for as long as the deposit lives. */
    expect(e).not.toBeInstanceOf(DepositNotYetSeen);
    expect([messageOf(e), t.kept.size]).toEqual([expect.stringMatching(/the proof was not valid/u), 0]);
    await depositIntoCompanyVault(doors, VAULT, MONEY).catch(() => undefined);
    expect(t.w.built).toHaveLength(2);
  });

  it('A DEPOSIT THE CHAIN REFUSED IS SAID SO AND LET GO, AND ONE STILL KEPT IS LET GO BY THE NEXT LOOK', async () => {
    for (const seenAtOnce of [true, false]) {
      const t = await setUp();
      let known = seenAtOnce;
      const seesTheRefusal = {
        ...t.b,
        vaultCallOnChain: async (i: { transaction: string }) =>
          known && i.transaction === FIRST_FINISHED
            ? { of: 'refused' as const, transactionHash: HASH }
            : { of: 'not-seen' as const }
      };
      const doors = { ...t.doors, builder: seesTheRefusal };
      const e = await depositIntoCompanyVault(doors, VAULT, MONEY).catch((x: unknown) => x);
      /* RED WHEN: the chain's own refusal is not looked for, so a deposit that is over is held for its whole window. */
      expect(e).toBeInstanceOf(seenAtOnce ? DepositRefusedOnChain : DepositNotYetSeen);
      if (!seenAtOnce) {
        known = true;
        expect(await settleDepositInFlight(doors, VAULT)).toEqual({ state: 'never-landed' });
      }
      expect(t.kept.size).toBe(0);
    }
  });

  it('A SEND THAT MAY HAVE LANDED IS KEPT IN FLIGHT, BEFORE THE WALLET IS ASKED, AND SAYS THE MONEY MAY HAVE MOVED', async () => {
    const t = await setUp();
    let keptBeforeTheWallet = false;
    t.w.sendFails = new Error('the connection dropped');
    const e = await depositIntoCompanyVault(
      {
        ...t.doors,
        pay: async (ask) => {
          keptBeforeTheWallet = t.kept.size === 1;
          return `${ask.transaction}+coins`;
        }
      },
      VAULT,
      MONEY
    ).catch((x) => x);
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    expect(messageOf(e)).toMatch(/^the deposit may have been sent/);
    expect(
      keptBeforeTheWallet,
      'RED WHEN: the record of the deposit is written after the wallet is asked, so a closed page loses it'
    ).toBe(true);
    expect(
      [...t.kept.values()].map((d) => d.coin),
      'RED WHEN: a send that may have landed is forgotten'
    ).toEqual([t.w.built[0]]);
  });

  it('A DEPOSIT, ITS WAIT AND ITS SETTLING READ THE VAULT ON THIS DEVICE, AND THE SERVICE IS NEVER ASKED WHAT THE VAULT HOLDS', async () => {
    const t = await setUp();
    const asked = { n: 0 };
    const doors = theServiceNeverAsked(t.doors, asked);
    /* RED WHEN: the deposit, or its wait for the note, reads the vault through the service's chain route. */
    await expect(depositIntoCompanyVault(doors, VAULT, MONEY)).rejects.toBeInstanceOf(DepositNotYetSeen);
    t.lands(t.w.built[0]!);
    /* RED WHEN: settling on its own reads the vault through the service's chain route. */
    expect(await settleDepositInFlight(doors, VAULT)).toMatchObject({ state: 'recorded', note: { createdIn: HASH } });
    expect(asked.n).toBe(0);
  });

  it('A DEPOSIT INTO A VAULT PINNED TO ANOTHER ACCOUNT, OR WHOSE STATE NAMES NONE, IS REFUSED BEFORE A COIN IS CHOSEN', async () => {
    const t = await setUp();
    for (const account of ['dd'.repeat(32), null]) {
      const b = {
        ...t.b,
        vaultOnChain: async (i: Parameters<VaultBuilderClient['vaultOnChain']>[0]) => ({
          ...(await t.b.vaultOnChain(i)),
          account
        })
      };
      /* RED WHEN: the account the vault is pinned to is not compared with the company's - its money would be paid out on somebody else's approvals. */
      await expect(depositIntoCompanyVault({ ...t.doors, builder: b }, VAULT, MONEY)).rejects.toThrow(
        /not pinned to your company's account, or its state is not a vault's/
      );
    }
    expect([t.w.built.length, t.w.sent.length, t.kept.size]).toEqual([0, 0, 0]);
  });

  it("A DEPOSIT INTO WHAT IS NOT A VAULT'S ADDRESS IS REFUSED BY NAME BEFORE ANYTHING IS READ, BUILT OR KEPT", async () => {
    const t = await setUp();
    /* RED WHEN: the vault's address is not checked before the deposit starts, so some later read refuses it in other words. */
    await expect(depositIntoCompanyVault(t.doors, 'not-a-vault', MONEY)).rejects.toBeInstanceOf(NotAVaultAddress);
    expect([t.w.built.length, t.w.sent.length, t.kept.size]).toEqual([0, 0, 0]);
  });

  it('A READ OF THE VAULT THAT FAILS ONCE THE DEPOSIT IS SENT SAYS IT MAY HAVE LANDED, NEVER THAT NOTHING WAS SENT', async () => {
    const t = await setUp();
    let reads = 0;
    const b = {
      ...t.b,
      vaultOnChain: async (i: Parameters<VaultBuilderClient['vaultOnChain']>[0]) => {
        reads += 1;
        if (reads > 1) throw new Error('the indexer did not answer');
        return t.b.vaultOnChain(i);
      }
    };
    const e = await depositIntoCompanyVault({ ...t.doors, builder: b }, VAULT, MONEY).catch((x) => x);
    /* RED WHEN: a read that fails while waiting for a sent deposit escapes as VaultNotReadHere, which says nothing was sent. */
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    expect([t.w.sent.length, t.kept.size], 'the deposit was sent and is kept on its way').toEqual([1, 1]);
  });

  it('WHAT THE SERVICE SAYS THE VAULT HOLDS IS NOT BELIEVED: A NOTE ONLY ITS ANSWER SHOWS IS NOT RECORDED', async () => {
    const t = await setUp();
    await expect(depositIntoCompanyVault(t.doors, VAULT, MONEY)).rejects.toBeInstanceOf(DepositNotYetSeen);
    const coin = t.w.built[0]!;
    const lying = {
      ...t.doors,
      service: {
        ...t.service,
        chain: async () =>
          view({
            heldByCommittee: true,
            started: true,
            state: 'AAAA',
            notes: [heldOf(coin)],
            everCreated: [outputOf(coin)]
          })
      }
    };
    /* RED WHEN: settling believes the service's notes - a deposit the chain does not hold is recorded as the vault's. */
    await expect(settleDepositInFlight(lying, VAULT)).rejects.toBeInstanceOf(DepositStillInFlight);
    expect((await t.pool.load(VAULT)).notes).toEqual([]);
  });

  it('A WALLET THAT NAMES NO INDEXER, OR A READ THAT FAILS ON THIS DEVICE: REFUSED BY NAME, NOTHING CHOSEN, KEPT OR SENT, AND THE SERVICE NOT ASKED IN ITS PLACE', async () => {
    const t = await setUp();
    const asked = { n: 0 };
    const e = await depositIntoCompanyVault(
      { ...theServiceNeverAsked(t.doors, asked), indexer: async () => null },
      VAULT,
      MONEY
    ).catch((x) => x);
    /* RED WHEN: a wallet that names no indexer falls back to the service's answer, or the refusal does not say what resolves it. */
    expect(e).toBeInstanceOf(VaultNotReadHere);
    expect(messageOf(e)).toMatch(
      /^your wallet did not say which indexer .* Unlock your wallet for this company again, then try again\. The company's service is not asked in its place\. Nothing was sent\.$/
    );
    const unread = await depositIntoCompanyVault(
      {
        ...theServiceNeverAsked(t.doors, asked),
        builder: {
          ...t.b,
          vaultOnChain: async () => {
            throw new Error('the indexer did not answer');
          }
        }
      },
      VAULT,
      MONEY
    ).catch((x) => x);
    /* RED WHEN: a read that failed on this device is answered from the service instead. */
    expect(unread).toBeInstanceOf(VaultNotReadHere);
    expect(messageOf(unread)).toMatch(/could not read the vault from the chain \(the indexer did not answer\)/);
    expect([t.w.built.length, t.w.sent.length, t.kept.size, asked.n]).toEqual([0, 0, 0, 0]);
  });

  it('A DEPOSIT NOT YET SEEN IS FOUND WHEN IT LANDS: THE NEXT ASK RECORDS IT, SAYS IT ARRIVED AND BUILDS NOTHING, UNDER ITS OWN TRANSACTION, AND THE POOL MATCHES THE CHAIN', async () => {
    const t = await setUp();
    const first = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    expect(first).toBeInstanceOf(DepositNotYetSeen);
    expect((await t.pool.load(VAULT)).notes, 'the note is not recorded before the chain holds it').toEqual([]);
    const firstCoin = t.w.built[0]!;
    t.lands(firstCoin);
    const stopped = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    /* RED WHEN: a second deposit is paid before the person was told that the first one arrived. */
    expect(stopped).toBeInstanceOf(EarlierDepositEnded);
    expect(messageOf(stopped)).toMatch(/earlier deposit into this vault has just been found: it arrived\./u);
    expect([t.w.built.length, t.kept.size]).toEqual([1, 0]);
    /* The same money again: its lowest slot is now the first deposit's, which is taken. */
    const second = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    const notes = (await t.pool.load(VAULT)).notes;
    /* RED WHEN: nothing looks for the earlier deposit again - the pool then never holds the note the chain does. */
    expect(
      notes.find((n) => n.nonce === firstCoin.nonce),
      'RED WHEN: the earlier deposit is not recorded once it lands'
    ).toMatchObject({ nonce: firstCoin.nonce, value: 7n, createdIn: HASH });
    expect(second, 'the second deposit then goes ahead, and is itself not yet seen').toBeInstanceOf(DepositNotYetSeen);
    expect(t.w.built, 'RED WHEN: the second deposit is not built').toHaveLength(2);
    expect(
      t.w.built[1]!.nonce,
      'RED WHEN: the second deposit of the same money is built from the coin the first one made'
    ).not.toBe(firstCoin.nonce);
    /* The pool holds exactly what the chain holds of these deposits. */
    expect(notes.map((n) => heldOf({ nonce: n.nonce, token: n.token, value: n.value.toString() })).sort()).toEqual(
      [...t.w.notes].sort()
    );
  });

  it("AN EARLIER DEPOSIT THAT HAS LANDED IS RECORDED EVEN WHEN THIS ONE IS REFUSED FOR THE CHAIN'S LEDGER VERSION", async () => {
    const t = await setUp();
    const first = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    expect(first).toBeInstanceOf(DepositNotYetSeen);
    const firstCoin = t.w.built[0]!;
    t.lands(firstCoin);
    await toldOf(t);
    const otherVersion = btoa('midnight:ledger-parameters[v9]:stand-in');
    const builderHere = {
      ...t.doors.builder,
      chainAtOneBlock: async () => ({
        blockHash: 'B1',
        vaultState: 'V',
        zswapState: 'Z',
        parameters: otherVersion,
        accountState: 'A'
      })
    };
    const second = await depositIntoCompanyVault({ ...t.doors, builder: builderHere }, VAULT, MONEY).catch((x) => x);
    expect(messageOf(second)).toMatch(/different ledger version/);
    /* RED WHEN: the ledger version is checked before the earlier deposit is settled, so a landed note waits for a page update. */
    expect(
      (await t.pool.load(VAULT)).notes.find((n) => n.nonce === firstCoin.nonce),
      'the landed deposit was not recorded'
    ).toMatchObject({ nonce: firstCoin.nonce, value: 7n, createdIn: HASH });
    expect(t.w.built, 'the refused deposit was built').toHaveLength(1);
  });

  it('WHILE AN EARLIER DEPOSIT CAN STILL LAND, NO SECOND ONE IS BUILT; ONCE IT CAN NO LONGER LAND, IT IS LET GO', async () => {
    const t = await setUp();
    await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    const before = (await t.records('deposit-journal').versions(VAULT)).length;
    const e = await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch((x) => x);
    /* RED WHEN: a second deposit of the same money is built while the first is unresolved - the same coin, refused after its fee. */
    expect(e).toBeInstanceOf(DepositStillInFlight);
    expect(t.w.built, 'nothing is built for the second deposit').toHaveLength(1);
    expect((await t.records('deposit-journal').versions(VAULT)).length, 'no line is filed for it').toBe(before);
    t.deviceClockGains(24 * 60 * 60_000);
    await expect(
      settleDepositInFlight(t.doors, VAULT),
      "RED WHEN: a deposit is let go by this device's own clock"
    ).rejects.toBeInstanceOf(DepositStillInFlight);
    t.later(LIVES_FOR + LANDS_BY_MARGIN_MS);
    await expect(
      settleDepositInFlight(t.doors, VAULT),
      'RED WHEN: a deposit is let go before it can no longer land'
    ).rejects.toBeInstanceOf(DepositStillInFlight);
    t.later(1);
    const unread = {
      ...t.doors,
      builder: {
        ...t.doors.builder,
        vaultOnChain: async () => {
          throw new Error('the indexer did not answer');
        }
      }
    };
    await expect(
      settleDepositInFlight(unread, VAULT),
      'RED WHEN: a deposit is let go while the vault cannot be read'
    ).rejects.toMatchObject({ name: 'DepositStillInFlight', unread: true });
    expect(await settleDepositInFlight(t.doors, VAULT)).toEqual({ state: 'never-landed' });
    expect(t.kept.size).toBe(0);
    expect((await t.pool.load(VAULT)).notes, 'RED WHEN: a deposit that never landed is recorded').toEqual([]);
  });

  it('A FOLLOW-UP RECORDS ONLY WHAT THE VAULT HOLDS, AND ONLY UNDER A TRANSACTION WHOSE EVENTS SHOW IT', async () => {
    /* The chain made the coin and the vault's notes, read a moment apart, do not show it: nothing is recorded, and it is kept. */
    const apart = await setUp();
    await depositIntoCompanyVault(apart.doors, VAULT, MONEY).catch(() => undefined);
    apart.w.everCreated.push(outputOf(apart.w.built[0]!));
    apart.later(DEPOSIT_TIME_TO_LIVE_MS * 2);
    await expect(settleDepositInFlight(apart.doors, VAULT)).rejects.toBeInstanceOf(DepositLandedNotYetRecorded);
    expect((await apart.pool.load(VAULT)).notes, "RED WHEN: a note the vault's notes do not hold is recorded").toEqual(
      []
    );
    expect(
      apart.kept.size,
      'RED WHEN: a deposit the chain made is forgotten before it is recorded, however long ago it was sent'
    ).toBe(1);
    apart.w.notes.push(heldOf(apart.w.built[0]!));
    apart.w.events.set(HASH, [
      {
        transactionHash: HASH,
        details: { tag: 'zswapOutput', commitment: outputOf(apart.w.built[0]!), contract: VAULT, mtIndex: '4' }
      }
    ]);
    expect(await settleDepositInFlight(apart.doors, VAULT)).toMatchObject({
      state: 'recorded',
      note: { createdIn: HASH }
    });

    /* The vault's history does not list the transaction yet: nothing is recorded, and it is kept. */
    const nameless = await setUp();
    const waited = await depositIntoCompanyVault(
      {
        ...nameless.doors,
        pay: async (ask) => {
          nameless.w.notes.push(heldOf(nameless.w.built[0]!));
          return `${ask.transaction}+coins`;
        }
      },
      VAULT,
      MONEY
    ).catch((x) => x);
    expect(waited, 'RED WHEN: a note is recorded under a transaction nothing established').toBeInstanceOf(
      DepositLandedNotYetRecorded
    );
    expect((await nameless.pool.load(VAULT)).notes).toEqual([]);
    expect(nameless.kept.size).toBe(1);
  });

  it("A DEPOSIT IN THE VAULT WHOSE RECORD CANNOT BE WRITTEN IS TOLD AS IN THE VAULT, AND THE NEXT ONE SAYS IT IS THE EARLIER ONE'S", async () => {
    const t = await setUp();
    const refusing = {
      ...t.doors,
      pay: async (ask: { transaction: string }) => {
        t.lands(t.w.built[t.w.built.length - 1]!);
        return `${ask.transaction}+coins`;
      },
      records: (r: WireRecord) => {
        const store = t.records(r);
        if (r !== 'pool') return store;
        return new Proxy(store, {
          get: (of, key) =>
            key === 'put'
              ? async () => {
                  throw new Error('the service answered 500');
                }
              : Reflect.get(of, key).bind(of)
        });
      }
    };
    const e = await depositIntoCompanyVault(refusing, VAULT, MONEY).catch((x: unknown) => x);
    /* RED WHEN: our service, by refusing one write, has a deposit that is in the vault told as one that was never made. */
    expect(e).toBeInstanceOf(DepositLandedNotYetRecorded);
    expect(t.kept.size).toBe(1);
    await toldOf(t);
    const next = await depositIntoCompanyVault(refusing, VAULT, MONEY).catch((x: unknown) => x);
    /* RED WHEN: the ending of the earlier deposit is shown as the ending of a new one that was never built. */
    expect(next).toBeInstanceOf(EarlierDepositNotRecorded);
    expect(messageOf(next)).toMatch(/your earlier deposit is in the vault.*nothing new was built or sent/u);
    /* RED WHEN: the person reads why the record could not be written in the words of the read that failed. */
    expect(messageOf(next)).not.toMatch(/answered 500|version|pool|\(/u);
    expect(next).toHaveProperty('cause');
    expect(t.w.built).toHaveLength(1);
  });

  it('ONLY THE DEPOSIT THE PERSON WAS SHOWN IS MARKED AS TOLD', async () => {
    const t = await setUp();
    await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    await earlierDepositTold(t.doors, VAULT, 'the claim of one another window settled');
    /* RED WHEN: a newer deposit is marked by a question about an older one, so nobody is ever told how it ended. */
    expect((await t.doors.inFlight.get(VAULT))?.told).toBeUndefined();
  });

  it('HOW AN EARLIER DEPOSIT ENDED IS READ WITH NOTHING WRITTEN, AND ONCE IT IS TOLD THE NEXT ONE RECORDS IT AND GOES ON', async () => {
    const landed = await setUp();
    const over = await setUp();
    for (const t of [landed, over]) await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    expect(await earlierDepositHere(landed.doors, VAULT)).toMatchObject({ now: 'may-arrive' });
    landed.lands(landed.w.built[0]!);
    over.later(DEPOSIT_TIME_TO_LIVE_MS * 2);
    const coin = { token: MONEY.token, value: '7' };
    expect(await earlierDepositHere(landed.doors, VAULT)).toMatchObject({ now: 'owed-its-record', ...coin });
    expect(await earlierDepositHere(over.doors, VAULT)).toMatchObject({ now: 'never-arrived', ...coin });
    /* RED WHEN: looking files or lets go, so a question after it is refused or the record goes unshown. */
    for (const t of [landed, over]) {
      expect((await t.pool.load(VAULT)).notes).toEqual([]);
      expect(t.kept.size).toBe(1);
      await toldOf(t);
      /* RED WHEN: a person is asked about the same ended deposit a second time. */
      expect(await earlierDepositHere(t.doors, VAULT)).toBeNull();
      await expect(depositIntoCompanyVault(t.doors, VAULT, MONEY)).rejects.toBeInstanceOf(DepositNotYetSeen);
      expect(t.w.built).toHaveLength(2);
    }
    expect((await landed.pool.load(VAULT)).notes.map((n) => n.nonce)).toEqual([landed.w.built[0]!.nonce]);
  });

  it("a deposit that landed is said to have arrived before the vault's record opens for the person's new seat, and is settled only once it does", async () => {
    const t = await setUp();
    await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    const atTheNextSeat = { ...t.doors, me: { ...me, signerId: 'b2'.repeat(32) } };
    expect(await earlierDepositHere(atTheNextSeat, VAULT)).toMatchObject({ now: 'may-arrive' });
    t.lands(t.w.built[0]!);
    /* RED WHEN: the look fails with the record, so nothing more can be put into the vault, by a public deposit either. */
    expect(await earlierDepositHere(atTheNextSeat, VAULT)).toMatchObject({ now: 'record-closed', value: '7' });
    /* RED WHEN: a deposit is settled against a record nobody read, and is let go with nothing written. */
    await expect(settleDepositInFlight(atTheNextSeat, VAULT)).rejects.toThrow();
    expect(t.kept.size).toBe(1);
    expect(await settleDepositInFlight(t.doors, VAULT)).toMatchObject({ state: 'recorded' });
  });

  it('A DEPOSIT IS RECORDED UNDER ITS CREATING TRANSACTION ONCE IT LANDS, FOUND BY ITS OWN OUTPUT', async () => {
    const LANDED_IN = 'e7'.repeat(32);
    /* The vault's history lists the transaction by the time the note shows. */
    const nameless = await setUp();
    const done = await depositIntoCompanyVault(
      {
        ...nameless.doors,
        pay: async (ask) => {
          nameless.lands(nameless.w.built[0]!, LANDED_IN);
          return `${ask.transaction}+coins`;
        }
      },
      VAULT,
      MONEY
    );
    /* RED WHEN: the page stops looking the transaction up by the deposit's output - the note is then recorded with none. */
    expect(done.note.createdIn, 'RED WHEN: a deposit is recorded without its creating transaction').toBe(LANDED_IN);
    expect(done.notYetSpendable).toBeUndefined();
    expect(nameless.kept.size).toBe(0);

    /* The answer to the send was lost altogether and the page was closed; the next look from this browser records it. */
    const dropped = await setUp();
    dropped.w.sendFails = new Error('the connection dropped');
    await expect(depositIntoCompanyVault(dropped.doors, VAULT, MONEY)).rejects.toBeInstanceOf(DepositNotYetSeen);
    dropped.lands(dropped.w.built[0]!, LANDED_IN);
    const settled = await settleDepositInFlight(dropped.doors, VAULT);
    expect(
      settled,
      'RED WHEN: a deposit whose send outcome was unknown lands and is recorded with no creating transaction'
    ).toMatchObject({ state: 'recorded', note: { createdIn: LANDED_IN } });
    expect((await dropped.pool.load(VAULT)).notes[0]?.createdIn).toBe(LANDED_IN);

    /* Another vault's output under the same commitment is not this deposit's: the vault worker refuses it, so it is not recorded under it. */
    const foreign = await setUp();
    foreign.w.sendFails = new Error('the connection dropped');
    await depositIntoCompanyVault(foreign.doors, VAULT, MONEY).catch(() => undefined);
    const coin = foreign.w.built[0]!;
    foreign.w.notes.push(heldOf(coin));
    foreign.w.everCreated.push(outputOf(coin));
    foreign.w.events.set(LANDED_IN, [
      {
        transactionHash: LANDED_IN,
        details: { tag: 'zswapOutput', commitment: outputOf(coin), contract: VAULT, mtIndex: '4' }
      },
      {
        transactionHash: LANDED_IN,
        details: { tag: 'zswapOutput', commitment: outputOf(coin), contract: 'ee'.repeat(32), mtIndex: '5' }
      }
    ]);
    const refused = await settleDepositInFlight(foreign.doors, VAULT);
    expect(
      (await foreign.pool.load(VAULT)).notes[0]?.createdIn,
      'RED WHEN: the page records a transaction the vault worker did not establish'
    ).toBeUndefined();
    expect(refused).toHaveProperty('notYetSpendable', expect.stringMatching(/does not show this deposit/));
  });

  it('A DEPOSIT THE VAULT HOLDS WHOSE TRANSACTION CANNOT BE READ YET IS NOT RECORDED UNTIL IT CAN BE, OR UNTIL ITS TIME TO LIVE HAS PASSED', async () => {
    const t = await setUp();
    const e = await depositIntoCompanyVault(
      {
        ...t.doors,
        pay: async (ask) => {
          /* The note lands at once, and the indexer has not got the transaction's events. */
          t.w.notes.push(heldOf(t.w.built[0]!));
          return `${ask.transaction}+coins`;
        }
      },
      VAULT,
      MONEY
    ).catch((x) => x);
    /* RED WHEN: the note is recorded before the chain's events name its transaction. */
    expect(e).toBeInstanceOf(DepositLandedNotYetRecorded);
    expect((await t.pool.load(VAULT)).notes).toEqual([]);
    expect(t.kept.size, 'RED WHEN: it is forgotten while its note is unrecorded').toBe(1);
    await expect(settleDepositInFlight(t.doors, VAULT)).rejects.toBeInstanceOf(DepositLandedNotYetRecorded);
    /* Past its time to live, with the events still unreadable: recorded without a transaction, rather than blocking every later deposit. */
    t.later(DEPOSIT_TIME_TO_LIVE_MS + LANDS_BY_MARGIN_MS + 1);
    const gaveUp = await settleDepositInFlight(t.doors, VAULT);
    expect(
      gaveUp,
      'RED WHEN: a note the vault holds is kept waiting for ever on a transaction nobody can read'
    ).toMatchObject({ state: 'recorded', notYetSpendable: expect.stringMatching(/could not read the transfer/) });
    expect((await t.pool.load(VAULT)).notes[0]?.createdIn).toBeUndefined();
    expect(t.kept.size).toBe(0);

    /* And when the events do come in time, the note is recorded under its own transaction. */
    const u = await setUp();
    await depositIntoCompanyVault(
      {
        ...u.doors,
        pay: async (ask) => {
          u.w.notes.push(heldOf(u.w.built[0]!));
          return `${ask.transaction}+coins`;
        }
      },
      VAULT,
      MONEY
    ).catch(() => undefined);
    u.w.events.set(HASH, [
      {
        transactionHash: HASH,
        details: { tag: 'zswapOutput', commitment: outputOf(u.w.built[0]!), contract: VAULT, mtIndex: '4' }
      }
    ]);
    expect(await settleDepositInFlight(u.doors, VAULT)).toMatchObject({ state: 'recorded', note: { createdIn: HASH } });
    expect(u.kept.size).toBe(0);
  });

  it('EVENTS THE VAULT WORKER CANNOT JUDGE, OR CANNOT JUDGE YET, LEAVE THE DEPOSIT UNRECORDED UNTIL THEY CAN BE, OR UNTIL ITS TIME TO LIVE HAS PASSED', async () => {
    const judges: VaultBuilderClient['creatingTransaction'][] = [
      async () => {
        throw new Error('the part of this page that builds vault transactions stopped');
      },
      async () => ({ state: 'unreadable' })
    ];
    for (const judge of judges) {
      const t = await setUp();
      t.b.creatingTransaction = judge;
      await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
      t.lands(t.w.built[0]!);
      await expect(
        settleDepositInFlight(t.doors, VAULT),
        'RED WHEN: a deposit whose events were not judged is recorded, or reported as never showing it'
      ).rejects.toBeInstanceOf(DepositLandedNotYetRecorded);
      expect((await t.pool.load(VAULT)).notes).toEqual([]);
      expect(t.kept.size).toBe(1);
      t.later(DEPOSIT_TIME_TO_LIVE_MS + LANDS_BY_MARGIN_MS + 1);
      expect(
        await settleDepositInFlight(t.doors, VAULT),
        'RED WHEN: an unjudged transaction is given the words of a refused one'
      ).toMatchObject({ state: 'recorded', notYetSpendable: expect.stringMatching(/could not read the transfer/) });
    }
  });

  it("EVENTS SERVED UNDER ANOTHER TRANSACTION'S HASH DO NOT NAME THE DEPOSIT'S", async () => {
    const t = await setUp();
    await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    t.lands(t.w.built[0]!);
    t.w.events.set(
      HASH,
      t.w.events.get(HASH)!.map((e) => ({ ...e, transactionHash: 'e2'.repeat(32) }))
    );
    const settled = await settleDepositInFlight(t.doors, VAULT);
    expect(
      (await t.pool.load(VAULT)).notes[0]?.createdIn,
      'RED WHEN: the page names the transaction from the events it was served rather than the one its history lists'
    ).toBeUndefined();
    expect(settled).toHaveProperty('notYetSpendable', expect.stringMatching(/does not show this deposit/));
  });

  it('THE VAULT WORKER NAMES THE CREATING TRANSACTION, REFUSES ONE WHOSE EVENTS DO NOT SHOW THE NOTE, AND CALLS NO EVENTS UNREADABLE', async () => {
    const own = [
      {
        transactionHash: HASH,
        details: { tag: 'zswapOutput', commitment: 'aa'.repeat(32), contract: VAULT, mtIndex: '4' }
      }
    ];
    const ask = (commitment: string, events: typeof own) =>
      answerVaultAsk(async () => workerDepsWith({}), {
        id: 3,
        network: 'undeployed',
        ask: 'creating-transaction',
        vault: VAULT,
        commitment,
        transactionHash: HASH,
        events
      });
    expect(
      await ask('aa'.repeat(32), own),
      'RED WHEN: the worker does not name the transaction its events show'
    ).toEqual({ id: 3, ok: true, ask: 'creating-transaction', answer: { state: 'found', createdIn: HASH } });
    expect(
      await ask('bb'.repeat(32), own),
      'RED WHEN: events that do not show the note are not a refusal'
    ).toHaveProperty('answer', { state: 'refused' });
    const another = own.map((e) => ({ ...e, transactionHash: 'e2'.repeat(32) }));
    expect(
      await ask('aa'.repeat(32), another),
      'RED WHEN: events from a transaction other than the one named are taken as its own'
    ).toHaveProperty('answer', { state: 'refused' });
    expect(
      creatingTransactionOfNote({ vault: VAULT, commitment: 'aa'.repeat(32), transactionHash: HASH, events: [] }),
      'RED WHEN: no events at all is judged a refusal, which would record the note as never shown'
    ).toEqual({ state: 'unreadable' });

    /* Through the page's own client, with every answer copied as a message between threads is. */
    const listeners: ((event: { data: unknown }) => void)[] = [];
    const client = vaultBuilderOver(
      {
        postMessage: (m: VaultAsk) => {
          void answerVaultAsk(async () => workerDepsWith({}), m).then((a) =>
            listeners.forEach((l) => l({ data: structuredClone(a) }))
          );
        },
        addEventListener: (_type, l) => {
          listeners.push(l);
        }
      },
      'undeployed'
    );
    expect(
      await client.creatingTransaction({
        vault: VAULT,
        commitment: 'aa'.repeat(32),
        transactionHash: HASH,
        events: own
      }),
      "RED WHEN: the page's client does not carry the worker's answer back"
    ).toEqual({ state: 'found', createdIn: HASH });
    expect(
      await client.creatingTransaction({
        vault: VAULT,
        commitment: 'bb'.repeat(32),
        transactionHash: HASH,
        events: own
      })
    ).toEqual({ state: 'refused' });
  });

  it('A NOTE ANOTHER SIGNER ALREADY RECORDED IS NOT RECORDED TWICE, AND IS SETTLED WITHOUT ASKING THE CHAIN', async () => {
    const t = await setUp();
    await depositIntoCompanyVault(t.doors, VAULT, MONEY).catch(() => undefined);
    const coin = t.w.built[0]!;
    t.lands(coin);
    const now = await t.pool.load(VAULT);
    await t.pool.save(
      VAULT,
      {
        notes: [...now.notes, { nonce: coin.nonce, token: MONEY.token, value: 7n, createdIn: HASH }]
      },
      now.readAt
    );
    const reads = t.w.lookups;
    expect(await settleDepositInFlight(t.doors, VAULT)).toEqual({ state: 'already-recorded' });
    expect(t.w.lookups, "RED WHEN: a deposit already in the record still waits on the chain's events").toBe(reads);
    expect((await t.pool.load(VAULT)).notes, 'RED WHEN: a note already in the record is added again').toHaveLength(1);
    expect(t.kept.size).toBe(0);
  });
});
