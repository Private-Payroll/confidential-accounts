/** A public deposit made in a signer's own wallet: exactly one, kept before anybody is asked for its fee, and done only once
 * the chain at the wallet's indexer shows it; the chain and the vault worker are stood in. */
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { VaultCallOnChain } from 'vaults-core/midnight/note-index.js';
import { accountAddressFrom, companyLabelFrom, vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it, vi } from 'vitest';

import type { CallKept, HandOver } from './hand-over.js';
import type { Kept } from './in-flight-on-this-device.js';
import {
  DepositNotSent,
  DepositNotYetSeen,
  DepositRefusedOnChain,
  DepositStartedElsewhere,
  NotAVaultAddress
} from './private-deposit-in-flight.js';
import {
  earlierPublicDepositsHere,
  publicDepositKept,
  publicDepositNeverLeft,
  type PublicDepositsInFlight,
  publicDepositsInFlight,
  type PublicDepositsKept,
  publicDepositsOver
} from './public-deposits-in-flight.js';
import { recordsHere } from './testing/records-here.js';
import type { TransactionRead } from './transaction-read-here.js';
import { whyNotOnlyThisPublicDeposit } from './vault-builder.js';
import { asTheLedgerReads, inFlightInMemory, standIn } from './vault-operation.test-support.js';
import { depositPubliclyIntoCompanyVault, type PublicDepositDoors } from './vault-public-deposit.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

const VAULT = vaultAddressFrom('ab'.repeat(32));
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
const PUBLIC_TOKEN = 'cd'.repeat(32);
const PRIVATE_TOKEN = '5e'.repeat(32);
const FORTY = { token: PUBLIC_TOKEN as Hex, value: 40n };
const PARAMS = btoa('midnight:ledger-parameters[v8]:stand-in');
const CHAIN_HASH = 'c4'.repeat(32);
const LANDED = { of: 'landed', transactionHash: CHAIN_HASH } as const;
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
};
/* When the deposit the wallet signed stops being valid, as its own bytes say. */
const TTL = 1_800_000_000_000;
const FINISHED = 'PROVEN+coins';

interface Over {
  /** What the wallet's indexer shows of the deposit on each look, in turn; the last answer repeats. */
  readonly shown?: readonly (VaultCallOnChain | Error)[];
  /** What the worker reads off the finished deposit, over what it reads off the deposit as built; null, nothing. */
  readonly read?: Partial<TransactionRead> | null;
  /** The same for the deposit as built. */
  readonly built?: null;
  readonly started?: boolean;
  /** Whether each read of the vault finds it retired, or fails; the last answer stands for every read after it. */
  readonly retired?: readonly (boolean | Error)[];
  /** Why the vault, as its deploy left it, was not the company's. */
  readonly bornHeld?: string | Error | null;
  readonly handOver?: (kept: CallKept | undefined) => Promise<void>;
  /** The newest block's own time. */
  readonly blockTime?: () => number;
}

/** A stood-in chain and worker, the wallet's doors, and every call to them written down in order. */
const setUp = (over: Over = {}, list = new Map<string, Kept<PublicDepositsKept>>()) => {
  const log: string[] = [];
  let looks = 0;
  let reads = 0;
  const asBuilt = {
    identifiers: ['00aa'],
    timeToLive: TTL,
    ...asTheLedgerReads([{ address: VAULT, entryPoint: 'depositUnshielded', segments: [0] }]),
    coinsForContracts: [],
    publicTakes: [{ address: VAULT, entryPoint: 'depositUnshielded', colour: PUBLIC_TOKEN, amount: '40' }],
    publicDeposits: [{ vault: VAULT, colour: PUBLIC_TOKEN, amount: '40' }]
  };
  const builder = standIn<VaultBuilderClient>({
    vaultOnChain: async () => {
      log.push('read the vault');
      const found = over.retired ?? [false];
      const retired = found[Math.min(reads++, found.length - 1)]!;
      if (retired instanceof Error) throw retired;
      return {
        onChain: true,
        state: 'AAAA',
        notes: [],
        notesFromThisBuild: true,
        retired,
        everCreated: [],
        account: ACCOUNT,
        started: over.started !== false,
        circuits: null,
        accountCircuits: null
      };
    },
    vaultAsDeployed: async (i: { holders: unknown }) => {
      log.push(`read its deploy, held ${String(i.holders)}`);
      if (over.bornHeld instanceof Error) throw over.bornHeld;
      return { refusal: over.bornHeld ?? null };
    },
    chainAtOneBlock: async () => ({
      blockHash: 'B1',
      vaultState: 'V',
      zswapState: 'Z',
      parameters: PARAMS,
      accountState: 'A'
    }),
    accountPresence: async () => ({ held: true, blockHeight: 1, blockTime: over.blockTime?.() ?? TTL, ttl: null }),
    publicDeposit: async (i: { vault: string; token: string; amount: string; parameters: string }) => {
      log.push(`built ${i.vault.slice(0, 2)} ${i.token.slice(0, 2)} ${i.amount} ${i.parameters === PARAMS}`);
      return { tx: 'PROVEN' };
    },
    vaultCallOnChain: async () => {
      log.push('looked');
      const shown = over.shown ?? [LANDED];
      const a = shown[Math.min(looks++, shown.length - 1)]!;
      if (a instanceof Error) throw a;
      return a;
    },
    readTransaction: async (i: { transaction: string }) => {
      if (i.transaction === 'PROVEN') return over.built === null ? null : asBuilt;
      return over.read === null ? null : { ...asBuilt, ...over.read };
    }
  });
  const inMemory = inFlightInMemory<PublicDepositsKept>(list);
  const publicInFlight: PublicDepositsInFlight = {
    ...inMemory,
    change: (v, decide) =>
      inMemory.change(v, (there) => {
        const next = decide(there);
        log.push(`kept ${next?.deposits.filter((d) => d.over !== true).length ?? 0}`);
        return next;
      })
  };
  const handOver: HandOver = {
    path: 'chain',
    toChain: async (tx, call, kept) => {
      log.push(`handed over ${tx} as ${call.kind}`);
      await over.handOver?.(kept);
    }
  };
  const doors: PublicDepositDoors = {
    sleep: async () => undefined,
    waitMs: 3,
    everyMs: 1,
    company: LABEL,
    account: ACCOUNT,
    builder,
    indexer: async () => INDEXER,
    onChain: async (v) =>
      standIn<Awaited<ReturnType<PublicDepositDoors['onChain']>>>({ holders: { adoptedVaults: [v] } }),
    publicInFlight,
    shown: new Set(),
    addressOf: async () => () => 'aa'.repeat(32),
    pay: async (ask) => {
      log.push('asked the wallet');
      return `${ask.transaction}+coins`;
    },
    handOver
  };
  const open = async () =>
    ((await publicInFlight.get(VAULT))?.deposits ?? []).filter((d) => d.over !== true).map((d) => d.transaction);
  return { log, doors, open, list, looks: () => looks };
};

const put = (doors: PublicDepositDoors) => depositPubliclyIntoCompanyVault(doors, VAULT, FORTY);
const failureOf = async (doing: Promise<unknown>): Promise<unknown> =>
  doing.then(
    () => null,
    (e: unknown) => e
  );
const handedOverIn = (log: readonly string[]) => log.filter((l) => l.startsWith('handed over'));

describe("A PUBLIC DEPOSIT FROM THE SIGNER'S OWN WALLET", () => {
  it('is built for this vault, token and amount, kept before it is handed over, and done once the chain shows it', async () => {
    const t = setUp({ shown: [{ of: 'not-seen' }, LANDED] });
    const stages: string[] = [];
    const done = await put({ ...t.doors, progress: (s) => void stages.push(s) });
    expect(done).toEqual({ transactionHash: CHAIN_HASH });
    /* RED WHEN: the deposit is handed over before this device has kept it, or is still kept once the chain shows it. */
    expect(t.log).toEqual([
      'read the vault',
      'read its deploy, held at-its-deploy',
      'built ab cd 40 true',
      'asked the wallet',
      'kept 1',
      `handed over ${FINISHED} as public-deposit`,
      'looked',
      'looked',
      'kept 0'
    ]);
    /* RED WHEN: a public deposit's steps are said out of order, or one is never said. */
    expect(stages).toEqual([
      'checking the vault',
      'building the deposit',
      'asking your wallet',
      'sending the deposit',
      'waiting for the chain',
      'done'
    ]);
  });

  it('refuses what is not a vault, not a token or not an amount before anything is read', async () => {
    const t = setUp();
    for (const named of ['not-a-vault', VAULT.toUpperCase()]) {
      /* RED WHEN: a vault address in another spelling than the reader of addresses takes is built for. */
      const e = await failureOf(depositPubliclyIntoCompanyVault(t.doors, named as Hex, FORTY));
      expect(e).toBeInstanceOf(NotAVaultAddress);
    }
    for (const [money, says] of [
      [{ ...FORTY, value: 0n }, /^an amount of nothing is not a deposit\./u],
      [{ ...FORTY, token: 'tNIGHT' }, /^this is not a public token a vault can hold\./u]
    ] as const) {
      const e = await failureOf(depositPubliclyIntoCompanyVault(t.doors, VAULT, money));
      expect(messageOf(e)).toMatch(says);
      expect(e).toHaveProperty('nothingWasSent', true);
    }
    expect(t.log).toEqual([]);
  });

  it('puts nothing into a vault that takes no money or that the company did not hold from its first transaction', async () => {
    for (const [over, says] of [
      [{ started: false }, /^this vault has not been started/u],
      /* RED WHEN: a vault made by somebody else is paid into because the account adopted it. */
      [
        { bornHeld: 'this vault was made by somebody else.' },
        /^No money goes into this vault: this vault was made by/u
      ],
      [
        { bornHeld: new Error('the indexer did not answer') },
        /^this wallet could not read who held this vault when it/u
      ]
    ] as const) {
      const t = setUp(over);
      const e = await failureOf(put(t.doors));
      expect(messageOf(e)).toMatch(says);
      expect(e).toHaveProperty('nothingWasSent', true);
      expect(t.log.filter((l) => !l.startsWith('read'))).toEqual([]);
    }
  });

  it('asks the wallet nothing when this device could not watch the deposit arrive', async () => {
    for (const missing of ['publicDeposit', 'vaultCallOnChain', 'readTransaction'] as const) {
      const t = setUp();
      const doors = { ...t.doors, builder: { ...t.doors.builder, [missing]: undefined } };
      /* RED WHEN: a public deposit is started where nobody could say whether it arrived. */
      expect(messageOf(await failureOf(put(doors))), missing).toMatch(/cannot build a public deposit and watch it/u);
      expect(t.log, missing).toEqual([]);
    }
  });

  /* What the wallet signs in place of the deposit built here: each one changes the read of it, or of the deposit as built. */
  const take = (over: Record<string, string> = {}) => ({
    address: VAULT,
    entryPoint: 'depositUnshielded',
    colour: PUBLIC_TOKEN,
    amount: '40',
    ...over
  });
  const theCall = { address: VAULT, entryPoint: 'depositUnshielded', segments: [0] };
  for (const [why, read, built] of [
    [
      'taking in no public token',
      { publicTakes: [], publicDeposits: [{ vault: VAULT, refused: 'not-one-token' }] },
      undefined
    ],
    [
      'taking in the token and amount twice',
      { publicTakes: [take(), take()], publicDeposits: [{ vault: VAULT, colour: PUBLIC_TOKEN, amount: '80' }] },
      undefined
    ],
    [
      'into another vault',
      {
        publicTakes: [take({ address: 'ef'.repeat(32) })],
        publicDeposits: [{ vault: 'ef'.repeat(32), colour: PUBLIC_TOKEN, amount: '40' }]
      },
      undefined
    ],
    [
      'of another amount',
      { publicTakes: [take({ amount: '41' })], publicDeposits: [{ vault: VAULT, colour: PUBLIC_TOKEN, amount: '41' }] },
      undefined
    ],
    [
      'of another token',
      {
        publicTakes: [take({ colour: '77'.repeat(32) })],
        publicDeposits: [{ vault: VAULT, colour: '77'.repeat(32), amount: '40' }]
      },
      undefined
    ],
    [
      "into another of the vault's circuits",
      { publicTakes: [take({ entryPoint: 'deposit' })], publicDeposits: [] },
      undefined
    ],
    [
      'whose call is split across the two parts of the transaction',
      { publicDeposits: [{ vault: VAULT, refused: 'split' }] },
      undefined
    ],
    ['whose public deposit call cannot be read', { publicDeposits: [{ vault: VAULT, refused: 'unread' }] }, undefined],
    [
      'with a call more than was built',
      { calls: [theCall, { address: 'ef'.repeat(32), entryPoint: 'payout', segments: [1] }] },
      undefined
    ],
    ['without the call built', { calls: [] }, undefined],
    ['with the call moved to another part', { calls: [{ ...theCall, segments: [0, 1] }] }, undefined],
    [
      'making a private coin for a contract and spending it again',
      { coinsForContracts: [{ contract: VAULT, commitment: 'e1'.repeat(32), madeAndSpent: true }] },
      undefined
    ],
    [
      'creating a private coin for a contract',
      { coinsForContracts: [{ contract: VAULT, commitment: 'e1'.repeat(32) }] },
      undefined
    ],
    ['whose public takes cannot be read', { publicTakes: null }, undefined],
    ['for a deposit this device cannot read as built', undefined, null]
  ] as const) {
    it(`a finished deposit ${why} is not handed over, and nothing is kept of it`, async () => {
      const t = setUp({ ...(read === undefined ? {} : { read }), ...(built === undefined ? {} : { built }) });
      const e = await failureOf(put(t.doors));
      /* RED WHEN: a finished deposit of another amount, token, vault or call is handed over all the same. */
      expect(e).toBeInstanceOf(DepositNotSent);
      expect(messageOf(e)).toMatch(/the deposit the wallet finished is not the one this device built: /u);
      expect(handedOverIn(t.log)).toEqual([]);
      expect(await t.open()).toEqual([]);
      /* RED WHEN: a split call is refused without saying why. */
      if (why.includes('split')) expect(messageOf(e)).toMatch(/its call is split across two parts of the transaction/u);
    });
  }

  it('one whose end cannot be read is not handed over', async () => {
    for (const read of [{ timeToLive: null }, { identifiers: [] }]) {
      const t = setUp({ read });
      const e = await failureOf(put(t.doors));
      /* RED WHEN: a deposit this device could never say is over is sent all the same. */
      expect(messageOf(e)).toMatch(/could not read until when it can arrive/u);
      expect(handedOverIn(t.log)).toEqual([]);
    }
  });
});

describe('HOW A PUBLIC DEPOSIT ENDS', () => {
  const refusal = () => Object.assign(new Error('the network would not take it'), { nothingWasSent: true });

  it('refused at the door with no fee payer asked, it was not sent, and is let go', async () => {
    const t = setUp({
      handOver: async () => {
        throw refusal();
      }
    });
    const e = await failureOf(put(t.doors));
    expect(e).toBeInstanceOf(DepositNotSent);
    expect(messageOf(e)).toMatch(/^the deposit was not sent, so no money moved .* You can put money in again now\.$/u);
    /* RED WHEN: a deposit nobody ever held is kept, and warns before the next one. */
    expect(await t.open()).toEqual([]);
  });

  it('once a fee payer was asked, no refusal says it was not sent, and it is kept', async () => {
    const t = setUp({
      shown: [{ of: 'not-seen' }],
      handOver: async (kept) => {
        await kept?.feeAdded(null);
        throw refusal();
      }
    });
    const e = await failureOf(put(t.doors));
    /* RED WHEN: a payer that held the deposit and refused is read as a deposit that was not sent. */
    expect(e).toBeInstanceOf(DepositNotYetSeen);
    expect(e).toHaveProperty('until', TTL + LANDS_BY_MARGIN_MS);
    expect(messageOf(e)).toMatch(/^the deposit may have been sent.*Do not put the same money in again/u);
    expect(await t.open()).toEqual([FINISHED]);
    /* RED WHEN: a send that failed is waited for as if it had gone. */
    expect(t.looks()).toBe(1);
  });

  it('a send that failed and whose deposit the chain shows is done', async () => {
    const t = setUp({
      handOver: async () => {
        throw new Error('the connection dropped');
      }
    });
    /* RED WHEN: a lost answer is told as money that may not have moved, though the chain shows it moved. */
    expect(await put(t.doors)).toEqual({ transactionHash: CHAIN_HASH });
    expect(await t.open()).toEqual([]);
  });

  it('refused by the chain, it says so and is let go', async () => {
    const t = setUp({ shown: [{ of: 'refused', transactionHash: CHAIN_HASH }] });
    const e = await failureOf(put(t.doors));
    /* RED WHEN: a deposit whose part the chain refused is reported as paid in, or held. */
    expect(e).toBeInstanceOf(DepositRefusedOnChain);
    expect(await t.open()).toEqual([]);
  });

  it('refused by the chain, another is invited only where the vault, read again, still takes deposits', async () => {
    const refusedWith = async (after: boolean | Error) =>
      messageOf(
        await failureOf(
          put(setUp({ shown: [{ of: 'refused', transactionHash: CHAIN_HASH }], retired: [false, after] }).doors)
        )
      );
    expect(await refusedWith(false)).toMatch(/nothing went into the vault.*You can put money in again now\.$/u);
    const retired = await refusedWith(true);
    /* RED WHEN: a vault retired while the deposit was on its way still invites another, which it refuses too. */
    expect(retired).not.toMatch(/again now/u);
    expect(retired).toMatch(/nothing went into the vault.*This vault has been retired, so it takes no more money/u);
    /* RED WHEN: a vault that could not be read again is said to take money, or to be retired. */
    expect(await refusedWith(new Error('the indexer did not answer'))).toMatch(
      /nothing went into the vault\. Its network fee may have been spent\.$/u
    );
  });

  it('not shown, not known or not readable by the end of the wait, it may still land, and is kept', async () => {
    for (const shown of [
      { of: 'not-seen' },
      { of: 'not-known', why: 'its effect cannot be told' },
      new Error('the indexer did not answer')
    ] as const) {
      const t = setUp({ shown: [shown] });
      const e = await failureOf(put(t.doors));
      /* RED WHEN: a deposit nobody saw end is told as one that failed. */
      expect(e).toBeInstanceOf(DepositNotYetSeen);
      if (!('of' in shown)) expect(messageOf(e)).toMatch(/the indexer did not answer/u);
      expect(await t.open()).toEqual([FINISHED]);
    }
  });
});

describe('THE PUBLIC DEPOSITS A VAULT STILL HAS OPEN FROM THIS DEVICE', () => {
  const kept = (transaction: string) => ({ token: PUBLIC_TOKEN as Hex, value: '40', transaction, timeToLive: TTL });
  const nowWith = async (over: Over) => {
    const t = setUp(over);
    await publicDepositKept(t.doors.publicInFlight, VAULT, kept('one'), new Set());
    const [found] = await earlierPublicDepositsHere(t.doors, VAULT);
    /* RED WHEN: a deposit's record goes by looking, before the person was shown how it ended. */
    expect(await t.open()).toEqual(['one']);
    return found?.now;
  };

  it('one ended by what the chain shows, or by a block past its end; by nothing else, and looking lets none go', async () => {
    const notSeen = [{ of: 'not-seen' }] as const;
    const last = TTL + LANDS_BY_MARGIN_MS;
    expect(await nowWith({ shown: [LANDED], blockTime: () => 0 })).toBe('arrived');
    expect(await nowWith({ shown: [{ of: 'refused', transactionHash: CHAIN_HASH }], blockTime: () => 0 })).toBe(
      'never-arrived'
    );
    /* RED WHEN: a deposit is let go while a block could still take it. */
    expect(await nowWith({ shown: notSeen, blockTime: () => last })).toBe('may-arrive');
    expect(await nowWith({ shown: notSeen, blockTime: () => last + 1 })).toBe('never-arrived');
    /* RED WHEN: a deposit past its end is let go though the chain could not be asked whether it landed. */
    expect(await nowWith({ shown: [new Error('no answer')], blockTime: () => last + 1 })).toBe('may-arrive');
    /* RED WHEN: one the network lists with no result this can read is told as never arrived. */
    const unread = [{ of: 'not-known', why: 'no result' }] as const;
    expect(await nowWith({ shown: unread, blockTime: () => last + 1 })).toBe('not-told');
    expect(await nowWith({ shown: unread, blockTime: () => last })).toBe('may-arrive');
    /* RED WHEN: this device's own clock, long past the end, stands in for a block's time that could not be read. */
    expect(await nowWith({ shown: notSeen, blockTime: () => Number.NaN })).toBe('may-arrive');
  });

  it('one that never left takes only itself off the list, and the last one takes the list with it', async () => {
    const t = setUp();
    await publicDepositKept(t.doors.publicInFlight, VAULT, kept('one'), new Set());
    await publicDepositKept(t.doors.publicInFlight, VAULT, kept('two'), new Set(['one']));
    await publicDepositNeverLeft(t.doors.publicInFlight, VAULT, 'one');
    expect(await t.open()).toEqual(['two']);
    await publicDepositNeverLeft(t.doors.publicInFlight, VAULT, 'two');
    /* RED WHEN: an empty list is kept, which has no day to end on. */
    expect(t.list.size).toBe(0);
  });

  it('one that is over goes at the first write past its day', async () => {
    const t = setUp();
    await publicDepositKept(t.doors.publicInFlight, VAULT, kept('one'), new Set());
    await publicDepositsOver(t.doors.publicInFlight, VAULT, new Set(['one']));
    vi.useFakeTimers({ toFake: ['Date'], now: TTL + LANDS_BY_MARGIN_MS + 86_400_001 });
    try {
      /* RED WHEN: the list keeps every deposit ever made, or an old one stops a press that never saw it. */
      await publicDepositKept(t.doors.publicInFlight, VAULT, kept('two'), new Set());
    } finally {
      vi.useRealTimers();
    }
    expect(await t.open()).toEqual(['two']);
  });

  it('the same deposit pressed in two tabs leaves once: the second stops at one the person was not asked about', async () => {
    const browser = testBrowser();
    const inTab = () => publicDepositsInFlight(recordsHere(browser), { wrappingSecret: '4d'.repeat(32) as Hex });
    const [a, b] = [setUp({ shown: [LANDED] }), setUp({ shown: [LANDED] })];
    const ended = await Promise.all([
      failureOf(
        put({
          ...a.doors,
          publicInFlight: inTab(),
          handOver: { path: 'chain', toChain: async () => void a.log.push('handed over') }
        })
      ),
      failureOf(
        put({
          ...b.doors,
          publicInFlight: inTab(),
          handOver: { path: 'chain', toChain: async () => void b.log.push('handed over') }
        })
      )
    ]);
    /* RED WHEN: the list is looked at before the transaction that adds to it, so both tabs find it empty. */
    expect([...handedOverIn(a.log), ...handedOverIn(b.log)]).toHaveLength(1);
    expect(ended.filter((e) => e instanceof DepositStartedElsewhere)).toHaveLength(1);
  });

  it('one that landed before the second tab wrote its own down still stops it, and stops nothing asked for after it', async () => {
    const browser = testBrowser();
    const inTab = () => publicDepositsInFlight(recordsHere(browser), { wrappingSecret: '4d'.repeat(32) as Hex });
    const [first, second, later] = [setUp({ shown: [LANDED] }), setUp({ shown: [LANDED] }), setUp({ shown: [LANDED] })];
    const seenBySecond = await earlierPublicDepositsHere({ ...second.doors, publicInFlight: inTab() }, VAULT);
    expect(seenBySecond).toEqual([]);
    await put({ ...first.doors, publicInFlight: inTab() });
    /* RED WHEN: a deposit that landed leaves the list at once, so the second tab finds it empty and puts the money in again. */
    expect(await failureOf(put({ ...second.doors, publicInFlight: inTab() }))).toBeInstanceOf(DepositStartedElsewhere);
    expect(handedOverIn(second.log)).toEqual([]);
    const seen = await earlierPublicDepositsHere({ ...later.doors, publicInFlight: inTab() }, VAULT);
    /* RED WHEN: a person is told again of one that is over. */
    expect(seen.map((d) => d.now)).toEqual(['over']);
    const shown = new Set(seen.map((d) => d.deposit.transaction));
    await put({ ...later.doors, publicInFlight: inTab(), shown });
    expect(handedOverIn(later.log)).toHaveLength(1);
  });

  it('a deposit that cannot be kept is not handed over', async () => {
    const t = setUp();
    const browser = testBrowser();
    const records = recordsHere(browser);
    await records.read([]);
    browser.fill('for-good');
    const full = publicDepositsInFlight(records, { wrappingSecret: '4d'.repeat(32) as Hex });
    const e = await failureOf(put({ ...t.doors, publicInFlight: full }));
    /* RED WHEN: a deposit nobody has a record of is handed over. */
    expect(e).toHaveProperty('nothingWasSent', true);
    expect(messageOf(e)).toMatch(/no money moved. This browser is out of space/u);
    expect(handedOverIn(t.log)).toEqual([]);
  });
});

describe('THE WORKER BUILDS ONLY THE PUBLIC DEPOSIT ASKED FOR', () => {
  const effects = (over: Record<string, unknown> = {}) => ({
    claimedNullifiers: [],
    claimedShieldedReceives: [],
    claimedShieldedSpends: [],
    claimedContractCalls: [],
    shieldedMints: new Map(),
    unshieldedMints: new Map(),
    unshieldedOutputs: new Map(),
    claimedUnshieldedSpends: new Map(),
    unshieldedInputs: new Map([[{ tag: 'unshielded', raw: PUBLIC_TOKEN }, 40n]]),
    ...over
  });
  const tx = (
    call: Record<string, unknown> = {},
    intent: Record<string, unknown> = {},
    top: Record<string, unknown> = {}
  ) => ({
    intents: new Map([
      [
        7,
        {
          actions: [
            { address: VAULT, entryPoint: 'depositUnshielded', guaranteedTranscript: { effects: effects() }, ...call }
          ],
          ...intent
        }
      ]
    ]),
    ...top
  });
  const expect40 = { vault: VAULT, token: PUBLIC_TOKEN, amount: 40n };

  it("TAKES ONE CALL TO THIS VAULT'S PUBLIC DEPOSIT ASKING FOR EXACTLY THIS TOKEN AND AMOUNT", () => {
    expect(whyNotOnlyThisPublicDeposit(tx(), expect40)).toBeNull();
    expect(
      whyNotOnlyThisPublicDeposit(tx({ entryPoint: new TextEncoder().encode('depositUnshielded') }), expect40)
    ).toBeNull();
  });

  it('REFUSES ANYTHING ELSE, EACH FOR ITS OWN REASON', () => {
    const cases: [string, unknown, RegExp][] = [
      ['another vault', tx({ address: 'ee'.repeat(32) }), /does not call this vault's public deposit/],
      ['the private deposit', tx({ entryPoint: 'deposit' }), /does not call this vault's public deposit/],
      [
        'another amount',
        tx({
          guaranteedTranscript: {
            effects: effects({ unshieldedInputs: new Map([[{ tag: 'unshielded', raw: PUBLIC_TOKEN }, 41n]]) })
          }
        }),
        /exactly the token and amount/
      ],
      [
        'another token',
        tx({
          guaranteedTranscript: {
            effects: effects({ unshieldedInputs: new Map([[{ tag: 'unshielded', raw: PRIVATE_TOKEN }, 40n]]) })
          }
        }),
        /exactly the token and amount/
      ],
      [
        'two tokens',
        tx({
          guaranteedTranscript: {
            effects: effects({
              unshieldedInputs: new Map([
                [{ tag: 'unshielded', raw: PUBLIC_TOKEN }, 40n],
                [{ tag: 'unshielded', raw: PRIVATE_TOKEN }, 1n]
              ])
            })
          }
        }),
        /exactly the token and amount/
      ],
      [
        'money paid out',
        tx({
          guaranteedTranscript: {
            effects: effects({ unshieldedOutputs: new Map([[{ tag: 'unshielded', raw: PUBLIC_TOKEN }, 1n]]) })
          }
        }),
        /more than public money/
      ],
      [
        'a coin received',
        tx({ guaranteedTranscript: { effects: effects({ claimedShieldedReceives: ['c'] }) } }),
        /more than public money/
      ],
      [
        'another contract called',
        tx({ guaranteedTranscript: { effects: effects({ claimedContractCalls: [[0n, 'x', 'y', 0n]] }) } }),
        /more than public money/
      ],
      ['nothing readable', tx({ guaranteedTranscript: { effects: null } }), /could not be read/],
      [
        'two calls',
        { intents: new Map([[7, { actions: [tx().intents.get(7)!.actions[0], tx().intents.get(7)!.actions[0]] }]]) },
        /not one call/
      ],
      ['a private coin', tx({}, {}, { guaranteedOffer: { outputs: [1] } }), /private money as well/],
      [
        'a private coin in a fallible part',
        tx({}, {}, { fallibleOffer: new Map([[1, { outputs: [1] }]]) }),
        /private money as well/
      ],
      [
        'a public coin claimed for someone',
        tx({ guaranteedTranscript: { effects: effects({ claimedUnshieldedSpends: new Map([[['t', 'a'], 1n]]) }) } }),
        /more than public money/
      ],
      [
        'public money of its own',
        tx({}, { guaranteedUnshieldedOffer: { inputs: [], outputs: [1] } }),
        /public money of its own/
      ],
      /* RED WHEN: the page proves a deposit split across the two parts, which the chain could half apply and the service refuses. */
      [
        'the call split across the two parts',
        tx({ fallibleTranscript: { effects: effects({ unshieldedInputs: new Map() }) } }),
        /split across two parts of the transaction/
      ]
    ];
    for (const [why, t, says] of cases) {
      /* RED WHEN: the worker proves a public deposit that asks for anything but this token and amount into this vault. */
      expect(whyNotOnlyThisPublicDeposit(t, expect40), why).toMatch(says);
    }
  });
});
