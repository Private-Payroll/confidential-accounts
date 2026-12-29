import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import { describe, expect, it } from 'vitest';

import { checkTheDepositsFiled } from './check-what-this-browser-sent.js';
import { fundableOrThrow } from './vault-fundable-here.js';
import { vaultNotesHere } from './vault-notes-here.js';
import type { ShownOfAVault } from './vault-operation.test-support.js';
import { inFlightInMemory, standIn } from './vault-operation.test-support.js';
import { mergeNotesInCompanyVault, payPrivatelyFromCompanyVault } from './vault-pay-privately-and-merge.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { depositIntoCompanyVault } from './vault-private-deposit.js';
import { depositPubliclyIntoCompanyVault } from './vault-public-deposit.js';
import { payPubliclyFromCompanyVault } from './vault-public-payout.js';
import { VaultNotReadHere, VaultNotTheCompanys, VaultStartOwed } from './vault-start-stops.js';
import type { VaultOnChainOnTheWire } from './vault-worker-client.js';

/*
 * Whether money may go in or out of a vault is one answer, read on this device from the chain at the wallet's indexer and
 * the person's own wallet; a stand-in wallet and indexer are all it is given, so a door it reaches beyond them is wrong.
 */
const VAULT = 'b1'.repeat(32) as Hex;
const ACCOUNT = 'ac'.repeat(32);
const OTHER_ACCOUNT = 'ad'.repeat(32);
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v3/graphql',
  indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
};

type Chain = Extract<VaultOnChainOnTheWire, { onChain: true }>;
/** The vault as the worker reads it: this build's layout and circuits, pinned to the company's account, started, empty. */
const startedVault = (over: Partial<Chain> = {}): Chain => ({
  onChain: true,
  state: 'AAAA',
  notes: [],
  notesFromThisBuild: true,
  retired: false,
  everCreated: [],
  account: ACCOUNT,
  started: true,
  circuits: null,
  accountCircuits: null,
  ...over
});

interface Stand {
  /** What the worker reads at the wallet's indexer, or what makes that read fail. */
  chain?: VaultOnChainOnTheWire | Error;
  /** The vaults the account has adopted as the person's wallet reads it, or the failure of that read. */
  adopted?: readonly string[] | Error;
  /** The wallet names no indexer. */
  noIndexer?: boolean;
  /** What the company's service would say of the vault's chain; it must never be what decides. */
  served?: Partial<ShownOfAVault>;
}

/** Every door the readers under test are handed, as one set. */
type Doors = Parameters<typeof depositIntoCompanyVault>[0] &
  Parameters<typeof depositPubliclyIntoCompanyVault>[0] &
  Parameters<typeof mergeNotesInCompanyVault>[0] &
  Parameters<typeof payPubliclyFromCompanyVault>[0] &
  Parameters<typeof fundableOrThrow>[0] &
  Parameters<typeof openCompanyVaultPool>[0] &
  Parameters<typeof vaultNotesHere>[0] &
  Parameters<typeof checkTheDepositsFiled>[0];

/** The answer money waits on, each read it refuses to go on from given as the state it comes to. */
const answerFor = async (
  doors: Parameters<typeof fundableOrThrow>[0],
  vault: Parameters<typeof fundableOrThrow>[1]
) => {
  try {
    return await fundableOrThrow(doors, vault);
  } catch (e) {
    if (e instanceof VaultNotTheCompanys && e.kind === 'not-adopted')
      return { of: 'not-adopted' as const, why: e.message };
    if (e instanceof VaultNotTheCompanys || e instanceof VaultNotReadHere)
      return { of: 'unreadable' as const, why: e.message };
    throw e;
  }
};

/** What a refusal's `why` says; throws for an answer that carries none. */
const whyOf = (answer: Awaited<ReturnType<typeof answerFor>>): string => {
  if (!('why' in answer)) throw new Error(`this answer, ${answer.of}, carries no reason`);
  return answer.why;
};

/** What the person's wallet reads of the company: only the vaults its account has adopted. */
const walletReads = (adoptedVaults: readonly string[]) =>
  standIn<Awaited<ReturnType<Doors['onChain']>>>({ holders: { adoptedVaults } });

/** The doors every reader of the answer has, and a count of how often the service was asked. */
const doorsFor = (stand: Stand = {}) => {
  const asked = { service: 0, reads: 0 };
  const inputs: unknown[] = [];
  const doors = standIn<Doors>({
    account: ACCOUNT,
    indexer: async () => (stand.noIndexer === true ? null : INDEXER),
    onChain: async () => {
      if (stand.adopted instanceof Error) throw stand.adopted;
      return walletReads(stand.adopted ?? [VAULT]);
    },
    builder: {
      vaultOnChain: async (input: unknown) => {
        asked.reads += 1;
        inputs.push(input);
        const chain = stand.chain ?? startedVault();
        if (chain instanceof Error) throw chain;
        return chain;
      }
    },
    /* The product's service type has no read of a vault: one asked for again would be counted here. */
    service: Object.assign(
      { made: async () => undefined },
      {
        chain: async () => {
          asked.service += 1;
          return { vault: VAULT, onChain: true, ...stand.served };
        }
      }
    ),
    inFlight: inFlightInMemory<never>(),
    sleep: async (): Promise<void> => undefined,
    waitMs: 3,
    everyMs: 1
  });
  return { doors, asked, inputs };
};

const NOT_PINNED =
  /^this vault is not pinned to your company's account, or its state is not a vault's, as the chain shows it, so money in it would be paid out on somebody else's approvals; no money goes in or out of it\.$/;
const NOT_STARTED =
  /^this vault has not been started: its first secret is not set, or not every signer's sealed copy is written\.$/;
const NOT_ON_CHAIN = 'the chain shows no vault at this address yet.';
/* Each start here stops before a secret is sealed, so no seat is ever read for one. */
const nothingToCheck = async (): Promise<void> => undefined;
const theWalletReadsNoSeat = async (): Promise<never> => {
  throw new Error('no seat is read: the start stopped before a secret was sealed');
};
const NOT_ADOPTED =
  /^this vault is not one your company's account has adopted, as your own wallet read the chain, so nothing is put into or paid from it\. Nothing was sent\.$/;

describe('WHETHER MONEY MAY GO IN OR OUT OF A VAULT, AS THIS DEVICE READS IT', () => {
  it("A VAULT THE COMPANY'S ACCOUNT ADOPTED, PINNED TO IT AND STARTED IS FUNDABLE FROM THE CHAIN THE WALLET READS ALONE", async () => {
    const { doors, asked } = doorsFor();
    const answer = await answerFor(doors, VAULT);
    /* RED WHEN: a vault adopted, pinned to the company's account and started is not answered as fundable, or the answer is not the one with the vault's state and notes. */
    expect(answer).toMatchObject({
      of: 'fundable',
      view: { vault: VAULT, onChain: true, state: 'AAAA', notes: [], everCreated: [] }
    });
    /* RED WHEN: the answer asks the company's service for any part of itself. */
    expect(asked).toEqual({ service: 0, reads: 1 });
  });

  it('A VAULT THE CHAIN DOES NOT SHOW, ONE NOT ADOPTED, ONE PINNED ELSEWHERE, ONE NOT STARTED AND ONE THAT CANNOT BE READ EACH GET THEIR OWN STATE AND SENTENCE', async () => {
    /* RED WHEN: a vault the indexer holds no state for is answered as anything but not on the chain. */
    expect(await answerFor(doorsFor({ chain: { onChain: false } }).doors, VAULT)).toEqual({
      of: 'not-on-chain',
      why: NOT_ON_CHAIN
    });
    /* RED WHEN: a vault missing from the account's adopted vaults, as the wallet reads them, is answered as fundable or as a failed read. */
    const unadopted = await answerFor(doorsFor({ adopted: [OTHER_ACCOUNT] }).doors, VAULT);
    expect(unadopted.of).toBe('not-adopted');
    expect(whyOf(unadopted)).toMatch(NOT_ADOPTED);
    /* RED WHEN: a vault this company retired is called one it never adopted, or a stranger's retired vault is called this company's. */
    const gone = { adopted: [], chain: startedVault({ retired: true }) };
    await expect(fundableOrThrow(doorsFor(gone).doors, VAULT)).rejects.toMatchObject({ kind: 'retired' });
    await expect(fundableOrThrow(doorsFor(gone).doors, VAULT)).rejects.toThrow(/has been retired from your company's/u);
    const strangers = { adopted: [], chain: startedVault({ retired: true, account: OTHER_ACCOUNT }) };
    await expect(fundableOrThrow(doorsFor(strangers).doors, VAULT)).rejects.toThrow(NOT_ADOPTED);
    /* RED WHEN: the account the vault is pinned to is not compared with the company's - its money would be paid out on somebody else's approvals. */
    const elsewhere = await answerFor(doorsFor({ chain: startedVault({ account: OTHER_ACCOUNT }) }).doors, VAULT);
    expect(elsewhere).toMatchObject({ of: 'pinned-elsewhere', view: { vault: VAULT } });
    expect(whyOf(elsewhere)).toMatch(NOT_PINNED);
    /* RED WHEN: a vault whose first secret or sealed copies are missing is answered as fundable. */
    const unstarted = await answerFor(doorsFor({ chain: startedVault({ started: false }) }).doors, VAULT);
    expect(unstarted).toMatchObject({ of: 'not-started', view: { vault: VAULT } });
    expect(whyOf(unstarted)).toMatch(NOT_STARTED);
    /* RED WHEN: a read that failed, a wallet that cannot say who holds the company or one that names no indexer is answered as a vault that is not the company's. */
    const failed = await answerFor(doorsFor({ chain: new Error('the indexer did not answer') }).doors, VAULT);
    expect(failed.of).toBe('unreadable');
    expect(whyOf(failed)).toMatch(/could not read the vault from the chain \(the indexer did not answer\)/);
    const silent = await answerFor(doorsFor({ adopted: new Error('the wallet is locked') }).doors, VAULT);
    expect(silent.of).toBe('unreadable');
    expect(whyOf(silent)).toMatch(
      /^your wallet could not say who holds this vault's company \(the wallet is locked\)\./
    );
    const noIndexer = await answerFor(doorsFor({ noIndexer: true }).doors, VAULT);
    expect(noIndexer.of).toBe('unreadable');
    expect(whyOf(noIndexer)).toMatch(/did not say which indexer it reads the chain through/);
  });

  it('A READ OF THE VAULT THAT CANNOT BE RELIED ON IS UNREADABLE, BEFORE IT IS PINNED ELSEWHERE OR NOT STARTED', async () => {
    /* A state that is not a vault's reads, at the worker, with no account and not started (`vault-on-chain-here.test.ts`). */
    const noAccount = await answerFor(
      doorsFor({ chain: startedVault({ account: null, started: false }) }).doors,
      VAULT
    );
    /* RED WHEN: a read that threw (no account, not started) is answered as pinned elsewhere or not started. */
    expect(noAccount.of).toBe('unreadable');
    /* A ledger not laid out as this build's vault is: which notes it holds, and whether it is started, are not known. */
    const layout = await answerFor(
      doorsFor({
        chain: startedVault({
          notesFromThisBuild: false,
          notesWhy: 'a field is missing',
          account: OTHER_ACCOUNT,
          started: false
        })
      }).doors,
      VAULT
    );
    /* RED WHEN: a vault whose ledger is not this build's is answered by its account or its start flag, or as fundable. */
    expect(layout.of).toBe('unreadable');
    expect(whyOf(layout)).toMatch(/not laid out the way this version of the product reads one.*\(a field is missing\)/);
    const layoutAlone = await answerFor(doorsFor({ chain: startedVault({ notesFromThisBuild: false }) }).doors, VAULT);
    expect(layoutAlone.of).toBe('unreadable');
  });

  it("A VAULT BOTH NOT ADOPTED AND NOT LAID OUT AS THIS BUILD READS ONE, OR WHOSE STATE COULD NOT BE READ AS A VAULT'S, IS UNREADABLE AND THE WALLET IS NOT ASKED", async () => {
    const layoutOver = { notesFromThisBuild: false, notesWhy: 'a field is missing' };
    for (const chain of [startedVault(layoutOver), startedVault({ account: null, started: false })]) {
      let asked = 0;
      const { doors } = doorsFor({ chain, adopted: [] });
      const counted = {
        ...doors,
        onChain: async () => {
          asked += 1;
          return walletReads([]);
        }
      };
      const answer = await answerFor(counted, VAULT);
      /* RED WHEN: the adoption is judged before the read, so a vault that cannot be read is answered as not adopted. */
      expect(answer.of).toBe('unreadable');
      /* RED WHEN: the wallet is asked who holds the company for a vault whose read already cannot be relied on. */
      expect(asked).toBe(0);
    }
    /* RED WHEN: the vault both unadopted and wrongly laid out is answered with the adoption's sentence. */
    const both = await answerFor(doorsFor({ chain: startedVault(layoutOver), adopted: [] }).doors, VAULT);
    expect(whyOf(both)).toMatch(/not laid out the way this version of the product reads one.*\(a field is missing\)/);
  });

  it('A SERVICE THAT SAYS THE VAULT IS FUNDABLE DOES NOT MAKE AN UNSTARTED, UNADOPTED OR UNREADABLE ONE FUNDABLE', async () => {
    const served = {
      fundable: true,
      why: null,
      started: true,
      heldByCommittee: true,
      state: 'AAAA',
      notes: [],
      everCreated: []
    };
    const started = doorsFor({ chain: startedVault({ started: false }), served });
    /* RED WHEN: the answer takes the start flag, or any verdict, from the company's service instead of the worker's read. */
    expect((await answerFor(started.doors, VAULT)).of).toBe('not-started');
    expect((await answerFor(doorsFor({ adopted: [], served }).doors, VAULT)).of).toBe('not-adopted');
    expect((await answerFor(doorsFor({ chain: new Error('down'), served }).doors, VAULT)).of).toBe('unreadable');
    expect([started.asked.service]).toEqual([0]);
  });
});

/** The four doors that move money and what each says when the answer is not fundable: today's words. */
const NOTE = { nonce: 'aa'.repeat(32), token: 'bb'.repeat(32), value: '5' };
const neverAsked = async (): Promise<never> => {
  throw new Error('a deposit was built for a vault that takes no money');
};
const gates: readonly (readonly [
  string,
  (doors: Doors) => Promise<unknown>,
  (reason: string) => RegExp,
  (reason: string) => RegExp
])[] = [
  [
    'a private deposit',
    (doors) => depositIntoCompanyVault(doors, VAULT, { token: 'bb'.repeat(32), value: 5n }),
    (reason) => new RegExp(`^${reason}$`, 'u'),
    (reason) => new RegExp(`^${reason}$`, 'u')
  ],
  [
    'a public deposit',
    (doors) =>
      depositPubliclyIntoCompanyVault(
        {
          ...doors,
          builder: {
            ...doors.builder,
            publicDeposit: neverAsked,
            vaultCallOnChain: neverAsked,
            readTransaction: neverAsked
          },
          addressOf: async () => () => 'aa'.repeat(32),
          publicInFlight: inFlightInMemory(),
          shown: new Set(),
          pay: async () => 'T'
        },
        VAULT,
        { token: 'bb'.repeat(32), value: 5n }
      ),
    (reason) => new RegExp(`^${reason}$`, 'u'),
    (reason) => new RegExp(`^${reason}$`, 'u')
  ],
  [
    'a private payment step',
    (doors) => mergeNotesInCompanyVault(doors, { vault: VAULT, notes: [NOTE, { ...NOTE, nonce: 'cc'.repeat(32) }] }),
    (reason) =>
      new RegExp(
        `^the chain, as this device read it, does not show this vault, so its record is not opened here and nothing is paid out of it\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      ),
    (reason) =>
      new RegExp(
        `^No payment can be made out of this vault yet, so none was prepared or recorded\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      )
  ],
  [
    'a private payment',
    (doors) =>
      payPrivatelyFromCompanyVault(doors, {
        order: standIn<PrivatePaymentOrderOnTheWire>({ vault: VAULT, opensAt: '0', closesAt: '99999999999' }),
        payment: standIn<PrivatePaymentOnTheWire>({ kind: 'shielded', paid: false })
      }),
    (reason) =>
      new RegExp(
        `^the chain, as this device read it, does not show this vault, so its record is not opened here and nothing is paid out of it\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      ),
    (reason) =>
      new RegExp(
        `^No payment can be made out of this vault yet, so none was prepared or recorded\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      )
  ],
  [
    'a public payment',
    (doors) =>
      payPubliclyFromCompanyVault(doors, {
        order: standIn<PrivatePaymentOrderOnTheWire>({ vault: VAULT, opensAt: '0', closesAt: '99999999999' }),
        payment: standIn<PrivatePaymentOnTheWire>({ kind: 'unshielded', paid: false })
      }),
    (reason) =>
      new RegExp(
        `^the chain, as this device read it, does not show this vault, so nothing is paid out of it\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      ),
    (reason) =>
      new RegExp(
        `^No payment can be made out of this vault yet, so none was prepared or recorded\\. Nothing was sent\\. Reason: ${reason}$`,
        'u'
      )
  ]
];
const escaped = (re: RegExp): string => re.source.replace(/^\^/u, '').replace(/\$$/u, '');

describe('EVERY DOOR THAT MOVES MONEY REFUSES ON THE ONE ANSWER, IN ITS OWN WORDS', () => {
  for (const [name, door, absent, refused] of gates) {
    it(`${name.toUpperCase()} IS REFUSED FOR A VAULT THE CHAIN DOES NOT SHOW, ONE PINNED ELSEWHERE, ONE NOT STARTED AND ONE THAT CANNOT BE READ AS A VAULT, BEFORE ANYTHING IS BUILT OR ASKED`, async () => {
      /* RED WHEN: this door decides for itself, or past the answer, or after it has built, chosen a coin, asked the wallet or written a line. */
      await expect(door(doorsFor({ chain: { onChain: false } }).doors)).rejects.toThrow(
        absent(NOT_ON_CHAIN.replace(/\./gu, '\\.'))
      );
      await expect(door(doorsFor({ chain: startedVault({ account: OTHER_ACCOUNT }) }).doors)).rejects.toThrow(
        refused(escaped(NOT_PINNED))
      );
      await expect(door(doorsFor({ chain: startedVault({ started: false }) }).doors)).rejects.toThrow(
        refused(escaped(NOT_STARTED))
      );
      /* RED WHEN: a read that threw is taken as a vault pinned to nothing and refused in other words, or let through. */
      await expect(door(doorsFor({ chain: startedVault({ account: null, started: false }) }).doors)).rejects.toThrow(
        refused(escaped(NOT_PINNED))
      );
      /* RED WHEN: a vault both unadopted and wrongly laid out is refused as one not adopted - a class that tells the page to adopt it. */
      const both = await door(
        doorsFor({ chain: startedVault({ notesFromThisBuild: false, notesWhy: 'a field is missing' }), adopted: [] })
          .doors
      ).catch((e: unknown) => e);
      expect(both).not.toBeInstanceOf(VaultNotTheCompanys);
      expect(messageOf(both)).toMatch(/not laid out the way this version of the product reads one/);
      /* A ledger of another layout is refused, with the product's own sentence. */
      await expect(
        door(doorsFor({ chain: startedVault({ notesFromThisBuild: false, notesWhy: 'a field is missing' }) }).doors)
      ).rejects.toThrow(/not laid out the way this version of the product reads one/);
    });

    it(`${name.toUpperCase()} STILL ENDS IN THE READ ERROR THAT STOPPED IT, AS ITS OWN CLASS`, async () => {
      /* RED WHEN: a wallet that cannot say who holds the company, or a vault not adopted, is turned into a plain refusal - the page can no longer tell it from a vault that is not ready. */
      const silent = await door(doorsFor({ adopted: new Error('the wallet is locked') }).doors).catch(
        (e: unknown) => e
      );
      expect(silent).toBeInstanceOf(VaultNotTheCompanys);
      expect(silent instanceof VaultNotTheCompanys && silent.kind).toBe('wallet-silent');
      const unadopted = await door(doorsFor({ adopted: [] }).doors).catch((e: unknown) => e);
      expect(unadopted).toBeInstanceOf(VaultNotTheCompanys);
      expect(unadopted instanceof VaultNotTheCompanys && unadopted.kind).toBe('not-adopted');
      expect(messageOf(unadopted)).toMatch(NOT_ADOPTED);
      /* RED WHEN: a read that fails on this device escapes as anything but `VaultNotReadHere`, which says the service is not asked in its place. */
      const failed = await door(doorsFor({ chain: new Error('the indexer did not answer') }).doors).catch(
        (e: unknown) => e
      );
      expect(failed).toBeInstanceOf(VaultNotReadHere);
      expect(messageOf(failed)).toMatch(
        /could not read the vault from the chain \(the indexer did not answer\)\. The company's service is not asked in its place\. Nothing was sent\.$/
      );
    });
  }
});

const RETIRED =
  /^this vault has been retired, so it takes no more money: the vault itself refuses a deposit once it is retired, even after it is adopted again\. Nothing was sent and no money moved\. Put the money into another of your company's vaults\.$/;

describe('A VAULT CARRYING ITS OWN RETIRED MARK TAKES NO DEPOSIT, AND STILL PAYS OUT', () => {
  const marked = () => doorsFor({ chain: startedVault({ retired: true }) });
  for (const [name, door] of gates.slice(0, 2)) {
    it(`${name.toUpperCase()} IS REFUSED BY THE VAULT'S OWN MARK, EVEN ADOPTED AGAIN, BEFORE ANYTHING IS BUILT OR ASKED`, async () => {
      /* RED WHEN: a deposit asks only whether the account holds the vault, so a vault adopted again after its retire is offered money its own deposit refuses. */
      await expect(door(marked().doors)).rejects.toThrow(RETIRED);
    });
  }
  for (const [name, door] of gates.slice(2)) {
    it(`${name.toUpperCase()} IS NOT REFUSED FOR THE MARK: WHAT A RETIRED VAULT HOLDS STAYS PAYABLE`, async () => {
      /* RED WHEN: a payment door refuses on the retired mark, so money in a vault adopted again can never be paid out. */
      const said = await door(marked().doors).then(
        () => null,
        (e: unknown) => messageOf(e)
      );
      expect(said ?? '').not.toMatch(/has been retired/);
    });
  }
});

describe('A READ THAT DOES NOT SAY WHETHER THE VAULT WAS RETIRED IS NEVER TAKEN AS NOT RETIRED', () => {
  for (const [name, door] of gates.slice(0, 2)) {
    it(`${name.toUpperCase()} IS REFUSED WHEN THE READ CARRIES NO RETIRED MARK, BEFORE ANYTHING IS BUILT OR ASKED`, async () => {
      const { retired: _r, ...unsaid } = startedVault();
      /* RED WHEN: a read with no retired mark is taken as a vault not retired, so money is offered to a vault that may refuse it. */
      await expect(door(doorsFor({ chain: standIn<VaultOnChainOnTheWire>(unsaid) }).doors)).rejects.toThrow(
        /does not say whether it was retired/u
      );
    });
  }
});

describe('THE READS THAT SHARE THE ONE READ KEEP THEIR CLASSES AND WORDS', () => {
  const poolDoors = (stand: Stand) => doorsFor(stand).doors;

  it('THE READ A START IS CARRIED ON FROM TURNS A VAULT NOT READ OR NOT ADOPTED INTO A SETTING UP THAT DID NOT FINISH, AND STAYS A PLAIN REFUSAL FOR ONE NOT PINNED', async () => {
    /* RED WHEN: a vault not adopted, or one this device could not read, stops a start as anything but `VaultStartOwed`, which names the vault. */
    const unadopted = await openCompanyVaultPool(
      poolDoors({ adopted: [] }),
      VAULT,
      nothingToCheck,
      theWalletReadsNoSeat
    ).catch((e: unknown) => e);
    expect(unadopted).toBeInstanceOf(VaultStartOwed);
    expect(unadopted instanceof VaultStartOwed && unadopted.vault).toBe(VAULT);
    expect(messageOf(unadopted)).toMatch(/this vault is not one your company's account has adopted/);
    const unread = await openCompanyVaultPool(
      poolDoors({ chain: new Error('the indexer did not answer') }),
      VAULT,
      nothingToCheck,
      theWalletReadsNoSeat
    ).catch((e: unknown) => e);
    expect(unread).toBeInstanceOf(VaultStartOwed);
    expect(messageOf(unread)).toMatch(/could not read the vault from the chain \(the indexer did not answer\)/);
    /* RED WHEN: a vault pinned to another account, or to nothing, is let into the pool, or refused as a start that can be finished. */
    for (const chain of [startedVault({ account: OTHER_ACCOUNT }), startedVault({ account: null, started: false })]) {
      const e = await openCompanyVaultPool(poolDoors({ chain }), VAULT, nothingToCheck, theWalletReadsNoSeat).catch(
        (x: unknown) => x
      );
      expect(e).not.toBeInstanceOf(VaultStartOwed);
      expect(messageOf(e)).toMatch(NOT_PINNED);
    }
    /* RED WHEN: a vault not laid out as this build's, or whose account could not be read, is let into the pool because the start read works out pinned alone. */
    const cannotBeRelied: readonly (readonly [VaultOnChainOnTheWire, RegExp])[] = [
      [
        startedVault({ notesFromThisBuild: false, notesWhy: 'a field is missing' }),
        /not laid out the way this version of the product reads one/
      ],
      [startedVault({ account: null }), NOT_PINNED]
    ];
    for (const [chain, words] of cannotBeRelied) {
      const e = await openCompanyVaultPool(
        poolDoors({ chain, adopted: [] }),
        VAULT,
        nothingToCheck,
        theWalletReadsNoSeat
      ).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(VaultNotTheCompanys);
      expect(messageOf(e)).toMatch(words);
    }
    /* RED WHEN: the vault the chain does not show yet is refused in other words than the chain's. */
    const absent = await openCompanyVaultPool(
      poolDoors({ chain: { onChain: false } }),
      VAULT,
      nothingToCheck,
      theWalletReadsNoSeat
    ).catch((e: unknown) => e);
    expect(messageOf(absent)).toBe(NOT_ON_CHAIN);
  });

  it("A CHECK OF WHAT THIS BROWSER SENT SAYS THE CHAIN SHOWS NO VAULT IN THE CHAIN'S OWN WORDS, WITHOUT ASKING WHO HOLDS IT", async () => {
    /* RED WHEN: the read for a vault the chain does not show carries other words, or a reason that is not the chain's. */
    const { doors } = doorsFor({ chain: { onChain: false }, adopted: new Error('never asked') });
    const e = await checkTheDepositsFiled(doors, VAULT).catch((x: unknown) => x);
    expect(messageOf(e)).toBe(NOT_ON_CHAIN);
    expect(e).not.toBeInstanceOf(VaultNotTheCompanys);
  });
});

describe("A VAULT OR AN ACCOUNT WHOSE CIRCUITS ARE NOT THIS APP'S TAKES AND PAYS OUT NO MONEY", () => {
  const vaultNot = {
    why: "no money goes in or out of this vault: its 'deposit' circuit is not the one this app's build compiled, so it would accept proofs this product never made. Nothing was sent.",
    circuit: 'deposit'
  };
  const accountNot = {
    why: "no money goes in or out of this vault, because the company's account it pays out on is not the one this app was built for: its 'setPolicy' circuit is not the one this app's build compiled, so it would accept proofs this product never made. Nothing was sent.",
    circuit: 'setPolicy'
  };
  const CHANGED =
    / If the company's super admins moved it to a newer build, it stays refused on this device until this device runs that build\.$/;

  it('THE ANSWER IS NOT-THIS-BUILD, NAMING THE CONTRACT AND THE CIRCUIT, FOR THE VAULT AND FOR ITS ACCOUNT', async () => {
    const vault = await answerFor(doorsFor({ chain: startedVault({ circuits: vaultNot }) }).doors, VAULT);
    /* RED WHEN: a vault whose deposit circuit is not this app's is answered fundable, or as anything a screen cannot tell from an unreadable one. */
    expect(vault).toMatchObject({
      of: 'not-this-build',
      contract: 'vault',
      circuit: 'deposit',
      view: { vault: VAULT }
    });
    expect(whyOf(vault).startsWith(vaultNot.why)).toBe(true);
    expect(whyOf(vault)).toMatch(CHANGED);
    const account = await answerFor(doorsFor({ chain: startedVault({ accountCircuits: accountNot }) }).doors, VAULT);
    /* RED WHEN: the account's circuits are not part of the answer - its vault then pays out on approvals its own circuits never asked for. */
    expect(account).toMatchObject({ of: 'not-this-build', contract: 'account', circuit: 'setPolicy' });
  });

  it('A VAULT NOT OF THIS BUILD THAT IS ALSO PINNED ELSEWHERE AND NOT STARTED IS ANSWERED NOT-THIS-BUILD, WITH THE NEWER-BUILD SENTENCE', async () => {
    for (const over of [{ circuits: vaultNot }, { accountCircuits: accountNot }]) {
      const answer = await answerFor(
        doorsFor({ chain: startedVault({ ...over, account: OTHER_ACCOUNT, started: false }) }).doors,
        VAULT
      );
      /* RED WHEN: a vault whose circuits are not this app's is answered pinned elsewhere or not started, which tell a screen nothing about updating the app. */
      expect(answer.of).toBe('not-this-build');
      /* RED WHEN: the refusal does not say that a vault moved to a newer build stays refused until this device runs it. */
      expect(whyOf(answer)).toMatch(CHANGED);
    }
  });

  it("A READ THAT DOES NOT SAY WHETHER THE CIRCUITS ARE THIS APP'S IS REFUSED, NEVER PASSED", async () => {
    const { circuits: _v, ...noVaultWord } = startedVault();
    const { accountCircuits: _a, ...noAccountWord } = startedVault();
    /* RED WHEN: a read with no word on the vault's circuits is taken as this build's. */
    expect(
      await answerFor(doorsFor({ chain: standIn<VaultOnChainOnTheWire>(noVaultWord) }).doors, VAULT)
    ).toMatchObject({
      of: 'not-this-build',
      contract: 'vault',
      circuit: null
    });
    /* RED WHEN: a read with no word on the account's circuits is taken as this build's. */
    expect(
      await answerFor(doorsFor({ chain: standIn<VaultOnChainOnTheWire>(noAccountWord) }).doors, VAULT)
    ).toMatchObject({
      of: 'not-this-build',
      contract: 'account',
      circuit: null
    });
  });

  it("THE READ FOR MONEY AND THE READ A START IS CARRIED ON FROM NAME THE COMPANY'S ACCOUNT AND REFUSE A CIRCUIT NOT THIS APP'S; A REBUILD DOES NEITHER", async () => {
    const money = doorsFor();
    await answerFor(money.doors, VAULT);
    /* RED WHEN: the read money waits on does not ask the worker to check the company's account. */
    expect(money.inputs).toEqual([{ vault: VAULT, account: ACCOUNT, indexer: INDEXER }]);
    const start = doorsFor({ chain: startedVault({ circuits: vaultNot }) });
    const e = await openCompanyVaultPool(start.doors, VAULT, nothingToCheck, theWalletReadsNoSeat).catch(
      (x: unknown) => x
    );
    /* RED WHEN: a start reads the vault without the company's account, or goes on with a vault this app cannot prove for. */
    expect(start.inputs[0]).toEqual({ vault: VAULT, account: ACCOUNT, indexer: INDEXER });
    expect(messageOf(e)).toContain(vaultNot.why);
    const account = doorsFor({ chain: startedVault({ accountCircuits: accountNot }) });
    const onAccount = await openCompanyVaultPool(account.doors, VAULT, nothingToCheck, theWalletReadsNoSeat).catch(
      (x: unknown) => x
    );
    /* RED WHEN: a start goes on with a company account this app cannot prove for. */
    expect(messageOf(onAccount)).toContain(accountNot.why);
    const rebuild = doorsFor({ chain: startedVault({ circuits: vaultNot }) });
    const notes = await vaultNotesHere(rebuild.doors, VAULT);
    /* RED WHEN: a rebuild of the vault's notes reads the account, or is refused on the circuits, which only the money doors judge. */
    expect(rebuild.inputs[0]).toEqual({ vault: VAULT, indexer: INDEXER });
    expect(JSON.stringify(notes)).not.toMatch(
      /circuit is not the one this app's build compiled|whether the vault's circuits/
    );
  });

  for (const [name, door, , refused] of gates) {
    it(`${name.toUpperCase()} IS REFUSED FOR A VAULT OR AN ACCOUNT NOT OF THIS BUILD, BEFORE ANYTHING IS BUILT OR ASKED`, async () => {
      const escapedWhy = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      /* RED WHEN: this door moves money into or out of a vault whose circuits, or whose account's, are not this app's. */
      await expect(door(doorsFor({ chain: startedVault({ circuits: vaultNot }) }).doors)).rejects.toThrow(
        refused(`${escapedWhy(vaultNot.why)}.*`)
      );
      await expect(door(doorsFor({ chain: startedVault({ accountCircuits: accountNot }) }).doors)).rejects.toThrow(
        refused(`${escapedWhy(accountNot.why)}.*`)
      );
    });
  }
});
