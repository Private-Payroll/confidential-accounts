/**
 * A call sent without our service submitting it has only its fee paid, by our fee sponsorship or by the person's own
 * DUST. The calls are the ledger's own, named by words the test writes as their bytes; `handOverFor` reads which way goes.
 */
import * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import {
  dustSpentOn,
  type Finished,
  finishedFrom,
  theFeeFor,
  withItsFeeAdded
} from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import {
  aCoinPaid,
  aCoinSpent,
  aPublicCoinToAPerson,
  callsIn,
  sending,
  type Unproven
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import {
  type ChainCall,
  handedOver,
  NotHandedOver,
  ONLY_BY_ITS_IDENTIFIERS,
  THE_CHAIN_IS_THE_RECORD
} from 'vaults-web-shared/hand-over.js';
import { describe, expect, it, vi } from 'vitest';

import type { StepContext } from '../actions/definition.js';
import { handOverFor, handOverMarked } from '../actions/hand-over-in-the-wallet.js';
import { facadeOf } from '../actions/own-wallet-double.test-support.js';
import type { StraightDoor } from '../actions/step-views.js';
import { viewsOfTheStep } from '../actions/step-views.test-support.js';
import { NOT_ON_THIS_WALLETS_LEDGER } from './carried.js';
import { ChainUnread } from './chain-read-wait.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import { FailedOnTheChain, type OwnWalletDoors } from './own-wallet.js';
import { ownWalletOverAFacade, type WalletInATest } from './own-wallet-over-a-facade.test-support.js';
import { type FeeAndSubmit, straightFromTheOwnWallet } from './sent-straight-to-the-chain.js';
type SubmittedTransaction = L.Transaction<L.SignatureEnabled, L.Proofish, L.Bindingish>;
const ours = identityFromWords(TEST_MNEMONIC);
const ACCOUNT = 'ac'.repeat(32);
const VAULT = 'fa'.repeat(32);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
/* The person says yes when their own DUST is offered for a fee. */
const YES: FeeAndSubmit = { offer: async () => true };

/** A call a table row names, some rows deliberately short of what the type asks, to see the wallet refuse them. */
const chainCallOf = (row: unknown): ChainCall => {
  const isChainCall = (x: unknown): x is ChainCall => typeof x === 'object' && x !== null && 'kind' in x;
  if (!isChainCall(row)) throw new Error('a table row names no kind of call');
  return row;
};

/** What a send rejected with: its words, and whether it says nothing was sent. */
const thrown = (x: unknown): { message: string; nothingWasSent?: unknown } => ({
  message: messageOf(x),
  nothingWasSent: fieldOf(x, 'nothingWasSent')
});

/** What the wallet's fake ledger reads a proven call from: the words the test wrote as its bytes. */
interface Wire {
  circuit?: string;
  to?: string;
  proof?: string;
  ttl?: number;
  calls?: { circuit: string; to: string }[];
  /* How the call was bound: the same as it was proven unless a sponsorship bound it again. */
  bound?: string;
  /* What a sponsorship added: a segment spending DUST, and anything else it slipped in. */
  fee?: { spends: number; calls?: { circuit: string; to: string }[]; registrations?: number };
}
const wireOf = (raw: Uint8Array): Wire => {
  const parsed: unknown = JSON.parse(Buffer.from(raw).toString());
  const isWire = (x: unknown): x is Wire => typeof x === 'object' && x !== null;
  if (!isWire(parsed)) throw new Error('the call is not words the fake ledger wrote');
  return parsed;
};
/** The same call with its intents' deadline moved to `ttl`: the ledger keeps its identifiers. */
const withDeadline = (call: Unproven, ttl: Date): Unproven => {
  const moved = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
    'signature',
    'pre-proof',
    'pre-binding',
    call.serialize()
  );
  const intents = moved.intents ?? new Map();
  for (const [segment, intent] of intents) {
    intent.ttl = ttl;
    intents.set(segment, intent);
  }
  moved.intents = intents;
  return moved;
};

/**
 * The ledger's own transactions for the words a test wrote: each call built once for the calls, proof and
 * binding its words name, and a sponsorship's answer that call with its fee added by the SDK's dust wallet and bound.
 */
const readByTheLedger = (made?: ReadonlyMap<string, SubmittedTransaction>) => {
  const built = new Map<string, Unproven>();
  const callOf = (t: Wire): Unproven => {
    const calls = t.calls ?? [{ circuit: t.circuit ?? '', to: t.to ?? '' }];
    const key = JSON.stringify([calls, t.proof ?? null, t.bound ?? null]);
    const known = built.get(key) ?? callsIn(calls.map((c) => [c.to, c.circuit] as const));
    built.set(key, known);
    return known;
  };
  /* A payer that changes nothing of the call adds its fee to the bytes it was `given`: bound anew they would differ. */
  const finishedOf = (t: Wire, given?: Uint8Array): SubmittedTransaction => {
    const named = t.ttl === undefined ? callOf(t) : withDeadline(callOf(t), new Date(t.ttl));
    const call = given === undefined ? named : finishedFrom(given);
    if (t.fee === undefined || t.fee.spends === 0)
      return given === undefined ? finishedFrom(named.bind().serialize()) : finishedFrom(given);
    const slipped = t.fee.calls !== undefined || (t.fee.registrations ?? 0) > 0;
    return withItsFeeAdded(
      call,
      slipped
        ? {
            calls: (t.fee.calls ?? []).map((c) => [c.to, c.circuit] as const),
            dustRegistered: (t.fee.registrations ?? 0) > 0
          }
        : undefined
    );
  };
  return {
    proven: (raw: Uint8Array): SubmittedTransaction => made?.get(Buffer.from(raw).toString()) ?? callOf(wireOf(raw)),
    finishedOf
  };
};

const theLedger = readByTheLedger();
/** What a fee payer hands back, as base64, for the words that say what it made of the call. */
const handedBack = (words: Wire, given?: string): string =>
  Buffer.from(
    theLedger.finishedOf(words, given === undefined ? undefined : Buffer.from(given, 'base64')).serialize()
  ).toString('base64');

type FacadeInATest = Awaited<ReturnType<WalletInATest['facade']>>;

/** The person's own wallet: the proven call read as the ledger reads the call its words name; each send and undo logged. */
const aWallet = (
  log: string[],
  made?: ReadonlyMap<string, SubmittedTransaction>,
  estimated: bigint[] = [],
  over: (facade: FacadeInATest) => Partial<FacadeInATest> = () => ({}),
  untilRead: WalletInATest['untilRead'] = async () => undefined
): OwnWalletDoors => {
  const read = (made === undefined ? theLedger : readByTheLedger(made)).proven;
  const ledger = {
    Transaction: {
      deserialize: (_s: 'signature', _p: 'proof', b: 'pre-binding' | 'binding', raw: Uint8Array) =>
        b === 'binding' ? finishedFrom(raw) : read(raw)
    }
  };
  return ownWalletOverAFacade({
    ledger: async () => ledger,
    signSegment: () => vi.fn<ReturnType<WalletInATest['signSegment']>>(),
    untilRead,
    facade: async () => {
      const facade = facadeOf({
        /* A handle the facade adopts carries the transaction its bytes are, read as the ledger reads them. */
        adoptTransaction: (bytes: Uint8Array) => finishedFrom(bytes),
        estimateTransactionFee: async (call: Finished) => {
          const fee = dustSpentOn(call);
          estimated.push(fee);
          return fee;
        },
        balanceFinalizedTransaction: async (call: Finished, options: { tokenKindsToBalance?: 'all' | string[] }) => {
          const kinds = options.tokenKindsToBalance;
          log.push(`fee in ${kinds === undefined || kinds === 'all' ? 'dust,shielded,unshielded' : kinds.join(',')}`);
          return { originalTransaction: call, balancingTransaction: theFeeFor(call) };
        },
        signRecipe: async (r: never) => r,
        finalizeRecipe: async (r: never) => r,
        submitTransaction: async (tx: unknown) => {
          const intents = fieldOf(tx, 'intents');
          log.push(
            intents instanceof Map && intents.size > 1 && log.includes('sponsored') ? 'sent as sponsored' : 'sent'
          );
        },
        revert: async () => {
          log.push('fee undone');
        }
      });
      return { ...facade, ...over(facade) };
    }
  });
};

const anAct = (
  fields: Record<string, string>,
  account: number | null = 0
): Pick<StepContext, 'intent' | 'held' | 'signal' | 'sendStraight' | 'confirmFee'> => ({
  intent: { name: 'approve-proposal', fields },
  held: { identity: ours, secret: new Uint8Array(32), ...(account === null ? {} : { account }) },
  signal: new AbortController().signal,
  /* The person says yes when their own DUST is offered for a fee. */
  confirmFee: async () => true,
  /* The runner's door for a call this wallet sends itself, with no read of the company to check here. */
  sendStraight: viewsOfTheStep(async () => {
    throw new Error('a hand-over reads nothing of the company here');
  }).sendStraight
});

describe('A CALL SENT STRAIGHT TO THE CHAIN', () => {
  it('one call to the contract the step names is paid for in DUST alone and sent', async () => {
    const log: string[] = [];
    await straightFromTheOwnWallet(
      () => aWallet(log),
      () => true,
      { over: false },
      YES
    )(b64({ circuit: 'approve', to: ACCOUNT }), {
      kind: 'account-call',
      contract: ACCOUNT,
      circuit: 'approve'
    });
    /* RED WHEN: the wallet pays in anything but DUST, or sends nothing. */
    expect(log).toEqual(['fee in dust', 'sent']);
  });

  it('a wallet that cannot read the chain to its end pays nothing and sends nothing, and says why', async () => {
    // RED WHEN: a fee is paid from DUST nobody has read up to date
    const log: string[] = [];
    const untilRead = vi.fn(() => Promise.reject(new ChainUnread(NOT_ON_THIS_WALLETS_LEDGER)));
    const sent = straightFromTheOwnWallet(
      () => aWallet(log, undefined, [], undefined, untilRead),
      () => true,
      { over: false },
      YES
    )(b64({ circuit: 'approve', to: ACCOUNT }), { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' });
    await expect(sent).rejects.toThrow(
      /could not learn from the network which ledger version.*asks the network again.*paid nothing and sent nothing/su
    );
    expect(untilRead).toHaveBeenCalledWith(['dust'], expect.any(Function));
    expect(log).toEqual([]);
  });

  it('a call to another contract, another circuit or a vault named as the account is refused before anything is paid, and says nothing was sent', async () => {
    for (const [tx, call] of [
      [
        { circuit: 'approve', to: VAULT },
        { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' }
      ],
      [
        { circuit: 'cancel', to: ACCOUNT },
        { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' }
      ],
      [
        { circuit: 'writeSecretCopy', to: ACCOUNT },
        { kind: 'vault-copy', contract: VAULT, circuit: 'writeSecretCopy' }
      ]
    ] as const) {
      const log: string[] = [];
      const e = await straightFromTheOwnWallet(
        () => aWallet(log),
        () => true,
        { over: false },
        YES
      )(b64(tx), call).then(
        () => null,
        (x: unknown) => x
      );
      /* RED WHEN: the person's wallet pays for, or sends, a call that is not the one the step makes. */
      expect(thrown(e).nothingWasSent).toBe(true);
      expect(log).toEqual([]);
    }
  });
});

describe("A VAULT'S RETIRE SENT STRAIGHT TO THE CHAIN", () => {
  const RETIRE = { kind: 'vault-retire', contract: VAULT, circuit: 'retire', account: ACCOUNT } as const;
  it("is paid for in DUST alone only as this vault's retire asking this company's account, and refused before anything is paid otherwise", async () => {
    const sent = async (calls: { circuit: string; to: string }[]) => {
      const log: string[] = [];
      const e = await straightFromTheOwnWallet(
        () => aWallet(log),
        () => true,
        { over: false },
        YES
      )(b64({ calls }), RETIRE).then(
        () => null,
        (x: unknown) => x
      );
      return { log, e };
    };
    expect(
      (
        await sent([
          { circuit: 'retire', to: VAULT },
          { circuit: 'vaultGovernance', to: ACCOUNT }
        ])
      ).log
    ).toEqual(['fee in dust', 'sent']);
    /* RED WHEN: the person's wallet pays for the account's retire without the vault's own, which is what refuses a vault holding money. */
    const alone = await sent([{ circuit: 'vaultGovernance', to: ACCOUNT }]);
    expect(thrown(alone.e).nothingWasSent).toBe(true);
    expect(alone.log).toEqual([]);
  });
});

describe('BEFORE THE PERSON IS ASKED FOR A FEE, THE CHAIN IS ASKED FOR THE CALL', () => {
  const pressedAgain = async (way: {
    readonly shown?: () => Promise<boolean>;
    readonly heldBefore?: boolean;
    readonly found?: boolean;
    readonly failed?: boolean;
    /** What passes while the wallet gets ready to pay. */
    readonly gettingReady?: () => void;
    /** A payer pays for this copy, which is sent and reaches a block. */
    readonly payerPays?: boolean;
  }) => {
    const log: string[] = [];
    const status = async () =>
      way.found === true || way.failed === true
        ? ({ found: true, status: way.failed === true ? 'FAILURE' : 'SUCCESS', segments: [] } as const)
        : ({ found: false } as const);
    const inABlockItsPartFailed: NonNullable<OwnWalletDoors['node']> = async (_mine, paid) => {
      await paid();
      log.push('sent');
      throw new FailedOnTheChain();
    };
    await straightFromTheOwnWallet(
      () => ({
        ...aWallet(log, undefined, [], undefined, async () => way.gettingReady?.()),
        chain: { status, newestBlock: async () => null },
        ...(way.payerPays === true && { node: inABlockItsPartFailed })
      }),
      () => true,
      { over: false },
      {
        offer: async () => {
          log.push('asked the person');
          return true;
        },
        sponsor: async (tx) => ({ tx: handedBack({ circuit: 'approve', to: ACCOUNT, fee: { spends: 1 } }, tx) })
      }
    )(
      b64({ circuit: 'approve', to: ACCOUNT }),
      { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' },
      {
        heldBefore: way.heldBefore ?? true,
        ...(way.payerPays === true ? {} : { payerNotAsked: 'the fee it added may still land' }),
        feeAdded: async () => undefined,
        payerSaidNo: async () => undefined
      },
      way.shown
    );
    return log;
  };

  it('bytes an earlier press handed over that landed since are paid for by nobody', async () => {
    /* RED WHEN: a person pays a second fee for a call the chain holds already. */
    expect(await pressedAgain({ found: true })).toEqual([]);
    expect(await pressedAgain({ shown: async () => true })).toEqual([]);
    /* RED WHEN: a call that is on no chain is taken as sent. */
    expect((await pressedAgain({ shown: async () => false }))[0]).toBe('asked the person');
  });

  it('a person who pays their own fees is not asked either, and the call itself is looked for only where another had it', async () => {
    /* RED WHEN: whoever asks no payer pays for what an earlier copy of the call already did. */
    expect(await pressedAgain({ heldBefore: false, shown: async () => true })).toEqual([]);
    /* RED WHEN: a call nobody ever had is looked for by its own identifiers, a read that can only say no. */
    expect((await pressedAgain({ heldBefore: false, found: true }))[0]).toBe('asked the person');
  });

  it('a copy whose own part failed is not told as failed where another did what it does', async () => {
    /* RED WHEN: a step that is done is told as failed because its second copy was. */
    expect(await pressedAgain({ failed: true, shown: async () => true })).toEqual([]);
    await expect(pressedAgain({ failed: true, shown: async () => false })).rejects.toThrow(FailedOnTheChain);
    /* RED WHEN: the same is told as failed where a payer paid for the second copy and it reached a block. */
    expect(await pressedAgain({ failed: true, payerPays: true, shown: async () => true })).toEqual(['sent']);
    await expect(pressedAgain({ failed: true, payerPays: true, shown: async () => false })).rejects.toThrow(
      FailedOnTheChain
    );
  });

  it('the chain is looked at again just before the question when the last look is old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let looks = 0;
    const shown = async () => (looks += 1) > 1;
    const gettingReady = () => void vi.setSystemTime(Date.now() + 60_000);
    const log = await pressedAgain({ shown, gettingReady }).finally(() => vi.useRealTimers());
    /* RED WHEN: a person is asked to pay for what landed while their wallet was getting ready. */
    expect(log).not.toContain('asked the person');
    expect(log).not.toContain('sent');
    expect(looks).toBe(2);
  });

  it('a read of the step that never answers holds the question up for half a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sent = pressedAgain({ shown: () => new Promise(() => undefined) });
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();
    /* RED WHEN: an indexer that hangs keeps a person from ever paying for their call. */
    expect((await sent)[0]).toBe('asked the person');
  });
});

describe("THE FEE IS OUR SPONSORSHIP'S, AND THE PERSON'S OWN DUST ONLY WHEN SPONSORSHIP CANNOT PAY", () => {
  const CALL = { circuit: 'approve', to: ACCOUNT };
  const APPROVE = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;
  /* A sponsorship that hands the call back with `added` as what it put in, logging that it was asked. */
  const sponsorship =
    (log: string[], added: Wire = { fee: { spends: 1 } }): FeeAndSubmit['sponsor'] =>
    async (tx) => {
      log.push('sponsored');
      return {
        tx: handedBack({ ...CALL, ...added }, Object.keys(added).every((k) => k === 'fee') ? tx : undefined)
      };
    };
  const send = async (way: (log: string[]) => FeeAndSubmit, tx: unknown = CALL) => {
    const log: string[] = [];
    const told: string[] = [];
    const estimated: bigint[] = [];
    const w = way(log);
    const e = await straightFromTheOwnWallet(
      () => aWallet(log, undefined, estimated),
      () => true,
      { over: false },
      { ...YES, ...w, ownDustPaid: () => told.push('own DUST') }
    )(b64(tx), APPROVE).then(() => null, thrown);
    return { log, told, e, estimated };
  };

  it('the sponsorship pays the fee: the wallet adds nothing, sends the call it handed back, and nothing is said', async () => {
    const { log, told, e } = await send((into) => ({ sponsor: sponsorship(into) }));
    /* RED WHEN: a call sent straight to the chain is paid from the person's DUST while sponsorship can pay. */
    expect(e).toBeNull();
    expect(log).toEqual(['sponsored', 'sent as sponsored']);
    expect(told).toEqual([]);
  });

  it("sponsorship that is down leaves the person's own DUST to pay, and says so once", async () => {
    for (const down of [
      { status: 503, nothingWasSent: true },
      { status: 502, nothingWasSent: true },
      { status: 504, nothingWasSent: true },
      { status: 422, code: 'fee-not-paid', nothingWasSent: true }
    ]) {
      const offered: (string | null)[] = [];
      const { log, told, e } = await send(() => ({
        sponsor: async () => {
          throw Object.assign(new Error('the fee payer did not pay this fee'), down);
        },
        offer: async (_fee, said) => {
          offered.push(said);
          return true;
        }
      }));
      /* RED WHEN: a call is not sent when sponsorship is down and the person holds DUST, or the window does not say who paid. */
      expect(e, JSON.stringify(down)).toBeNull();
      /* RED WHEN: sponsorship being down pays from the person's DUST without the offer, or its own words are kept from the person. */
      expect(offered).toEqual(['the fee payer did not pay this fee']);
      expect(log).toEqual(['fee in dust', 'sent']);
      expect(told).toEqual(['own DUST']);
    }
  });

  it("a refusal from sponsorship leads to the offer of the person's own DUST, with its words, and only a yes pays", async () => {
    for (const refused of [
      { status: 409, nothingWasSent: true },
      { status: 401 },
      { status: 422, nothingWasSent: true },
      {}
    ]) {
      const sponsor = async () => {
        throw Object.assign(new Error('this service pays no fee for a payment out of this vault'), refused);
      };
      const offered: (string | null)[] = [];
      const yes = await send(() => ({
        sponsor,
        offer: async (_fee, said) => {
          offered.push(said);
          return true;
        }
      }));
      /* RED WHEN: a sponsorship refusal is final and the person is not offered to pay from their own DUST. */
      expect(yes.e, JSON.stringify(refused)).toBeNull();
      expect(yes.log).toEqual(['fee in dust', 'sent']);
      /* RED WHEN: the offer hides what the sponsorship said. */
      expect(offered).toEqual(['this service pays no fee for a payment out of this vault']);
      const no = await send(() => ({ sponsor, offer: async () => false }));
      /* RED WHEN: a call a fee payer has held is told as not sent, though the payer can still send it. */
      expect(no.e?.nothingWasSent).toBe(false);
      expect(no.e?.message).toMatch(/you chose not to pay the fee from your own DUST.*may still go through/u);
      /* RED WHEN: a declined offer pays or sends anything. */
      expect(no.log).toEqual([]);
      expect(no.told).toEqual([]);
    }
  });

  it("a refusal of the call itself by the fee payer's checks still leads to the person's own DUST, for the same bytes", async () => {
    for (const marked of [{ callRefused: true }, { body: { callRefused: true } }]) {
      const offered: (string | null)[] = [];
      const { log, e } = await send(() => ({
        sponsor: async () => {
          throw Object.assign(new Error('this service pays no fee for a payment out of this vault'), {
            status: 409,
            nothingWasSent: true,
            ...marked
          });
        },
        offer: async (_fee, before) => {
          offered.push(before);
          return true;
        }
      }));
      /* RED WHEN: a fee payer's refusal ends the person's send before their own DUST is offered. */
      expect(offered, JSON.stringify(marked)).toEqual(['this service pays no fee for a payment out of this vault']);
      expect(e).toBeNull();
      expect(log).toEqual(['fee in dust', 'sent']);
    }
  });

  it("no fee is paid from the person's own DUST without their yes or their own choice", async () => {
    const down = async () => {
      throw Object.assign(new Error('the fee payer did not pay this fee'), { status: 503, nothingWasSent: true });
    };
    /* RED WHEN: with nobody to ask, the person's DUST pays all the same. */
    const nobody = await send(() => ({ sponsor: down, offer: undefined }));
    expect(nobody.e?.message).toMatch(/nobody could be asked/u);
    expect(nobody.log).toEqual([]);
    const asked: bigint[] = [];
    const chosen = await send((log) => ({
      sponsor: async (...a) => {
        log.push('sponsor asked');
        return sponsorship(log)!(...a);
      },
      ownWalletChosen: true,
      offer: async (fee) => {
        asked.push(fee);
        return true;
      }
    }));
    /* RED WHEN: the person chose their own wallet and the sponsorship is still asked. */
    expect(chosen.e).toBeNull();
    expect(chosen.log).toEqual(['fee in dust', 'sent']);
    /* RED WHEN: the fee is not worked out and shown before it is paid. */
    expect(asked).toEqual(chosen.estimated.map((fee) => fee + fee / 100n));
    expect(asked).toHaveLength(1);
    /* RED WHEN: a fee the person chose to pay is said to have been paid because sponsorship could not. */
    expect(chosen.told).toEqual([]);
  });

  it('a window stopped before a fee payer is asked sends nothing and says so; stopped after, the call may still land', async () => {
    const stoppedAfter = async (asks: number) => {
      const log: string[] = [];
      let asked = 0;
      const e = await straightFromTheOwnWallet(
        () => aWallet(log),
        () => (asked += 1) <= asks,
        { over: false },
        { sponsor: sponsorship(log) }
      )(b64(CALL), APPROVE).then(() => null, thrown);
      return { log, e };
    };
    const before = await stoppedAfter(0);
    /* RED WHEN: a stopped window still hands the call to a fee payer. */
    expect(before.log).toEqual([]);
    expect(before.e?.nothingWasSent).toBe(true);
    const after = await stoppedAfter(1);
    /* RED WHEN: a call a fee payer holds is told as not sent, or is sent though the person stopped it. */
    expect(after.log).toEqual(['sponsored']);
    expect(after.e?.nothingWasSent).toBe(false);
  });

  it("what a fee payer hands back that is not this very call with only its fee is never sent: the person's own DUST is offered next", async () => {
    const table: readonly (readonly [Wire, RegExp])[] = [
      [{ fee: { spends: 1, calls: [{ circuit: 'propose', to: ACCOUNT }] } }, /makes a call/u],
      [{ fee: { spends: 1, registrations: 1 } }, /registers DUST/u],
      [{ fee: { spends: 0 } }, /adds nothing/u],
      [{ circuit: 'cancel' }, /how the call is bound/u],
      [{ to: VAULT, fee: { spends: 1 } }, /how the call is bound/u],
      [{ proof: 'another proof', fee: { spends: 1 } }, /how the call is bound/u],
      [{ bound: 'bound again', fee: { spends: 1 } }, /how the call is bound/u],
      [{ ttl: 2, fee: { spends: 1 } }, /the deadline the call was built with/u]
    ];
    for (const [added, says] of table) {
      const offered: (string | null)[] = [];
      const { log, told, e } = await send((into) => ({
        sponsor: sponsorship(into, added),
        offer: async (_fee, before) => {
          offered.push(before);
          return true;
        }
      }));
      /* RED WHEN: a bad hand-back is sent, or ends the send with no offer of the person's own DUST. */
      expect(offered, JSON.stringify(added)).toEqual([expect.stringMatching(says)]);
      expect(e, JSON.stringify(added)).toBeNull();
      expect(log, JSON.stringify(added)).toEqual(['sponsored', 'fee in dust', 'sent']);
      expect(told).toEqual(['own DUST']);
    }
  });

  it("a call that is not the step's is refused before the sponsorship is asked", async () => {
    const { log, e } = await send((into) => ({ sponsor: sponsorship(into) }), { circuit: 'cancel', to: ACCOUNT });
    /* RED WHEN: our sponsorship is asked to pay for a call the step does not make. */
    expect(e?.nothingWasSent).toBe(true);
    expect(log).toEqual([]);
  });

  it('a call whose fee is paid goes to whoever submits it, finished, and once handed over a failure is never said as not sent', async () => {
    const handed: string[] = [];
    const { log, e } = await send((into) => ({
      sponsor: sponsorship(into),
      submit: async (finished) => {
        handed.push(finished);
      }
    }));
    /* RED WHEN: the company's own service is handed anything but the call with its fee paid, or the wallet also sends it. */
    expect(e).toBeNull();
    expect(handed.map((tx) => finishedFrom(Buffer.from(tx, 'base64')).intents?.size)).toEqual([2]);
    expect(log).toEqual(['sponsored']);
    const failed = await send((into) => ({
      sponsor: sponsorship(into),
      submit: async () => {
        throw new Error("the company's own service did not answer");
      }
    }));
    /* RED WHEN: a call that may have reached the company's own service is said as not sent, so it is sent again. */
    expect(failed.e?.nothingWasSent).not.toBe(true);
  });
});

describe('THE ACT IS TOLD OF EVERY CALL THIS WALLET HANDS OVER ITSELF', () => {
  const CALL = { circuit: 'approve', to: ACCOUNT };
  const APPROVE = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;
  const sponsored: FeeAndSubmit['sponsor'] = async (tx) => ({
    tx: handedBack({ ...CALL, fee: { spends: 1 } }, tx)
  });
  const down: FeeAndSubmit['sponsor'] = async () => {
    throw Object.assign(new Error('the fee payer did not pay this fee'), { status: 503, nothingWasSent: true });
  };
  const toldFor = async (way: FeeAndSubmit, tx: unknown = CALL): Promise<number> => {
    let told = 0;
    await straightFromTheOwnWallet(
      () => aWallet([]),
      () => true,
      { over: false },
      {
        ...YES,
        ...way,
        handedOver: () => {
          told += 1;
        }
      }
    )(b64(tx), APPROVE).catch(() => undefined);
    return told;
  };

  it("once for a call paid from the person's DUST, once sponsored, once handed to the company's own service, and never for one refused before", async () => {
    /* RED WHEN: a call the wallet sent itself on any way is not told to the act, so a stop after it says nothing left the wallet. */
    expect(await toldFor({})).toBe(1);
    expect(await toldFor({ sponsor: down })).toBe(1);
    expect(await toldFor({ sponsor: sponsored })).toBe(1);
    expect(await toldFor({ sponsor: sponsored, submit: async () => undefined })).toBe(1);
    expect(
      await toldFor({
        sponsor: sponsored,
        submit: async () => {
          throw new Error("the company's own service did not answer");
        }
      })
    ).toBe(1);
    /* RED WHEN: a call refused before anything was paid or sent is told to the act as handed over. */
    expect(await toldFor({ sponsor: sponsored }, { circuit: 'cancel', to: ACCOUNT })).toBe(0);
  });
});

describe("WHICH WAY AN ACT'S CALLS GO", () => {
  const wallet = (log: string[]) => ({ ownWallet: () => aWallet(log) });

  it("the offer of the person's own DUST is the action's fee question, with the fee shown, and a no sends nothing", async () => {
    for (const said of [true, false]) {
      const log: string[] = [];
      const asked: unknown[] = [];
      const act = {
        ...anAct({}),
        confirmFee: async (lines: unknown) => {
          asked.push(lines);
          return said;
        }
      };
      const over = handOverFor(act, wallet(log), { choice: { service: 'none' } });
      const e = await over.toChain!(b64({ circuit: 'approve', to: ACCOUNT }), {
        kind: 'account-call',
        contract: ACCOUNT,
        circuit: 'approve'
      }).then(() => null, thrown);
      /* RED WHEN: the hand-over pays from the person's DUST without asking the action's fee question, or shows no fee. */
      expect(asked).toEqual([
        [{ key: 'act.fee.own-offer', values: { fee: expect.any(String), specks: expect.any(String) } }]
      ]);
      /* RED WHEN: a no in the window still pays or sends. */
      expect(e === null, String(said)).toBe(said);
      expect(log.includes('sent'), String(said)).toBe(said);
    }
  });

  it("the company's choice decides, never what the act names", () => {
    for (const fields of [{}, { path: 'service' }, { path: 'chain' }] as Record<string, string>[]) {
      /* RED WHEN: a page naming a way in the act sends a company's calls anywhere but where the company chose. */
      expect(handOverFor(anAct(fields), wallet([])).path).toBe('chain');
      expect(handOverFor(anAct(fields), wallet([]), { choice: { service: 'none' } }).path).toBe('chain');
    }
  });

  it('with no wallet reached for the account, a call is not sent, and is said as not sent', async () => {
    const over = handOverFor(anAct({}, null), wallet([]), { choice: { service: 'none' } });
    const e: unknown = await handedOver(over, {
      tx: 'T',
      call: { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' },
      before: THE_CHAIN_IS_THE_RECORD,
      shown: ONLY_BY_ITS_IDENTIFIERS
    }).then(
      () => null,
      (x: unknown) => x
    );
    /* RED WHEN: a call no wallet can send is dropped in silence, or said as maybe sent. */
    expect(e).toBeInstanceOf(NotHandedOver);
    expect(e).toMatchObject({ nothingWasSent: true });
  });

  it('a later call through the same hand-over that fails before it is handed over undoes its own fee and says nothing was sent', async () => {
    const log: string[] = [];
    let opened = 0;
    const secondCannotSign = {
      ownWallet: () =>
        aWallet(log, undefined, [], () => {
          opened += 1;
          const n = opened;
          return {
            signRecipe: async (r) => {
              if (n === 2) throw new Error('the wallet could not sign');
              return r;
            }
          };
        })
    };
    const over = handOverFor(anAct({}), secondCannotSign, { choice: { service: 'none' } });
    const call = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;
    await over.toChain!(b64({ circuit: 'approve', to: ACCOUNT }), call);
    const e = await over.toChain!(b64({ circuit: 'approve', to: ACCOUNT }), call).then(() => null, thrown);
    /* RED WHEN: a call refused before its hand-over keeps the fee it booked, or is said as perhaps sent, because an earlier call was handed over. */
    expect(e?.nothingWasSent).toBe(true);
    expect(log.filter((l) => l === 'fee undone')).toHaveLength(1);
  });

  it('a call whose proof the network refuses is told to the act as one that can never land, after it was handed over', async () => {
    const told: string[] = [];
    const door: StraightDoor = {
      ready: async () => undefined,
      handedOver: () => void told.push('handed over'),
      refusedForGood: () => void told.push('refused for good')
    };
    const refusing = {
      ownWallet: () =>
        aWallet([], undefined, [], () => ({
          submitTransaction: async () => {
            throw await refusedAtTheDoor(1010, 'Custom error: 115');
          }
        }))
    };
    const act = { ...anAct({}), sendStraight: async <T>(send: (d: StraightDoor) => Promise<T>) => send(door) };
    const call = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;
    const over = handOverFor(act, refusing, { choice: { service: 'none' } });
    const e = await over.toChain!(b64({ circuit: 'approve', to: ACCOUNT }), call).then(() => null, thrown);
    expect(e?.nothingWasSent).toBe(true);
    /* RED WHEN: the window ends counting it among what may still reach the network. */
    expect(told).toEqual(['handed over', 'refused for good']);
  });

  it('the step is told a call may have been sent only once the wallet handed it over, never after a refusal before', async () => {
    const log: string[] = [];
    const over = handOverFor(anAct({}), wallet(log), { choice: { service: 'none' } });
    const refused = { over: false };
    await handOverMarked(over, refused).toChain!(b64({ circuit: 'cancel', to: ACCOUNT }), {
      kind: 'account-call',
      contract: ACCOUNT,
      circuit: 'approve'
    }).catch(() => undefined);
    /* RED WHEN: a call the wallet refused before paying anything is said to the person as maybe sent. */
    expect(refused.over).toBe(false);
    const sent = { over: false };
    await handOverMarked(over, sent).toChain!(b64({ circuit: 'approve', to: ACCOUNT }), {
      kind: 'account-call',
      contract: ACCOUNT,
      circuit: 'approve'
    });
    /* RED WHEN: a call the wallet sent is said to the person as not sent, so it is sent again. */
    expect(sent.over).toBe(true);
  });
});

describe("A VAULT'S START SENT STRAIGHT TO THE CHAIN IS HELD TO WHAT THE SERVICE WOULD RELAY", () => {
  const send = async (tx: unknown, call: Parameters<ReturnType<typeof straightFromTheOwnWallet>>[1]) => {
    const log: string[] = [];
    const e = await straightFromTheOwnWallet(
      () => aWallet(log),
      () => true,
      { over: false },
      YES
    )(b64(tx), call).then(
      () => null,
      (x: unknown) => x
    );
    return { log, refused: e === null ? null : messageOf(e) };
  };
  const SECRET = { kind: 'vault-secret', contract: VAULT, circuit: 'setNonceSecret', account: ACCOUNT } as const;
  const COPY = { kind: 'vault-copy', contract: VAULT, circuit: 'writeSecretCopy' } as const;

  it("a first secret set with the account's approval of it, and one sealed copy written to the vault, are paid for and sent", async () => {
    /* RED WHEN: the vault's first secret, or a sealed copy of it, cannot be sent straight to the chain. */
    expect(
      (
        await send(
          {
            calls: [
              { to: ACCOUNT, circuit: 'approveVaultChange' },
              { to: VAULT, circuit: 'setNonceSecret' }
            ]
          },
          SECRET
        )
      ).log
    ).toEqual(['fee in dust', 'sent']);
    expect((await send({ circuit: 'writeSecretCopy', to: VAULT }, COPY)).log).toEqual(['fee in dust', 'sent']);
  });

  it("a secret set without the account's approval, a copy to another contract, or a vault call naming no account is refused before anything is paid", async () => {
    for (const [tx, call] of [
      [{ circuit: 'setNonceSecret', to: VAULT }, SECRET],
      [
        {
          calls: [
            { to: ACCOUNT, circuit: 'approveVaultChange' },
            { to: ACCOUNT, circuit: 'setNonceSecret' }
          ]
        },
        SECRET
      ],
      [{ circuit: 'writeSecretCopy', to: ACCOUNT }, COPY],
      [
        {
          calls: [
            { to: VAULT, circuit: 'writeSecretCopy' },
            { to: VAULT, circuit: 'writeSecretCopy' }
          ]
        },
        COPY
      ],
      [
        {
          calls: [
            { to: ACCOUNT, circuit: 'approveVaultChange' },
            { to: VAULT, circuit: 'setNonceSecret' }
          ]
        },
        { ...SECRET, account: undefined }
      ]
    ] as const) {
      const { log, refused } = await send(tx, chainCallOf(call));
      /* RED WHEN: the person's wallet pays for a vault's start that the service would refuse to relay. */
      expect(refused, JSON.stringify(tx)).not.toBeNull();
      expect(log).toEqual([]);
    }
  });
});

/* A payment, a merge and a public payment out of the vault the ledger built, as `vault-submission.test.ts` builds them. */
describe('A PAYMENT OUT OF THE VAULT SENT STRAIGHT TO THE CHAIN IS HELD TO WHAT THE SERVICE WOULD RELAY, AND THE WALLET PAYS ONLY ITS FEE', () => {
  const OTHER = 'ee'.repeat(32);
  const coins = (...offers: L.ZswapOffer<L.PreProof>[]) => offers.reduce((all, one) => all.merge(one));
  const payout = (o: { readonly record?: string; readonly spent?: string } = {}) =>
    callsIn(
      [
        [o.record ?? ACCOUNT, 'recordPaymentFromVault'],
        [VAULT, 'payout']
      ],
      { guaranteedOffer: coins(aCoinSpent(10n, o.spent ?? VAULT), aCoinPaid(7n), aCoinPaid(3n, VAULT)) }
    );
  const merge = (...owners: string[]) =>
    callsIn([[VAULT, 'mergeNotes']], {
      guaranteedOffer: coins(...owners.map((o) => aCoinSpent(1n, o)), aCoinPaid(BigInt(owners.length), VAULT))
    });
  const publicPayout = (to = VAULT) =>
    callsIn(
      [
        [ACCOUNT, 'recordPaymentFromVault'],
        [to, 'payoutUnshielded', sending(1n)]
      ],
      { guaranteedUnshieldedOffer: aPublicCoinToAPerson() }
    );
  const PAYOUT = { kind: 'payout', contract: VAULT, circuit: 'payout', account: ACCOUNT } as const;
  const MERGE = { kind: 'merge', contract: VAULT, circuit: 'merge', account: ACCOUNT } as const;
  const PUBLIC = { kind: 'public-payout', contract: VAULT, circuit: 'payoutUnshielded', account: ACCOUNT } as const;
  const send = async (tx: SubmittedTransaction, call: Parameters<ReturnType<typeof straightFromTheOwnWallet>>[1]) => {
    const log: string[] = [];
    /* A step whose bytes its record keeps arrives finished; a public payment arrives proven. */
    const bytes = call.kind === 'public-payout' ? b64('T') : Buffer.from(tx.bind().serialize()).toString('base64');
    const e = await straightFromTheOwnWallet(
      () => aWallet(log, new Map([[JSON.stringify('T'), tx]])),
      () => true,
      { over: false },
      YES
    )(bytes, call).then(
      () => null,
      (x: unknown) => x
    );
    return { log, refused: e === null ? null : thrown(e) };
  };

  it("a payment, a merge and a public payment of the vault's own coins, asking the company's account where the service asks it, are paid for in DUST alone and sent", async () => {
    for (const [tx, call] of [
      [payout(), PAYOUT],
      [merge(VAULT, VAULT), MERGE],
      [publicPayout(), PUBLIC]
    ] as const) {
      /* RED WHEN: a payment out of the vault the service would relay cannot be sent straight to the chain, or the wallet pays it in anything but DUST. */
      const got = await send(tx, call);
      expect(got.refused?.message ?? null, call.kind).toBeNull();
      expect(got.log, call.kind).toEqual(['fee in dust', 'sent']);
    }
  });

  it("one spending another's coin, not asking the company's account, of the wrong kind, or naming no account is refused before anything is paid", async () => {
    for (const [tx, call] of [
      [payout({ spent: OTHER }), PAYOUT],
      [payout({ record: OTHER }), PAYOUT],
      [payout(), { ...PAYOUT, account: undefined }],
      [merge(VAULT), MERGE],
      [merge(VAULT, OTHER), MERGE],
      [publicPayout(OTHER), PUBLIC],
      [publicPayout(), PAYOUT],
      [payout(), PUBLIC]
    ] as const) {
      const { log, refused } = await send(tx, chainCallOf(call));
      /* RED WHEN: the person's wallet pays for, or sends, a payment out of the vault the service would refuse to relay. */
      expect(refused?.nothingWasSent, call.kind).toBe(true);
      expect(refused?.message, call.kind).toMatch(/the call is not the one this step sends/u);
      expect(log).toEqual([]);
    }
  });
});

describe("A PRIVATE REGISTRY'S WRITE SENT STRAIGHT TO THE CHAIN IS HELD TO WHAT THE FEE ROUTE WOULD PAY FOR", () => {
  it('one put to the registry named is paid for in DUST alone and sent; another circuit, contract or a second call is refused before anything is paid', async () => {
    const REGISTRY = '5e'.repeat(32);
    const put = { kind: 'registry-put', contract: REGISTRY, circuit: 'put' } as const;
    const log: string[] = [];
    await straightFromTheOwnWallet(
      () => aWallet(log),
      () => true,
      { over: false },
      YES
    )(b64({ circuit: 'put', to: REGISTRY }), put);
    /* RED WHEN: the registry's one write cannot be sent from the person's own wallet. */
    expect(log).toEqual(['fee in dust', 'sent']);
    for (const tx of [
      { circuit: 'other', to: REGISTRY },
      { circuit: 'put', to: ACCOUNT },
      {
        calls: [
          { circuit: 'put', to: REGISTRY },
          { circuit: 'put', to: REGISTRY }
        ]
      }
    ]) {
      const refusedLog: string[] = [];
      const e = await straightFromTheOwnWallet(
        () => aWallet(refusedLog),
        () => true,
        { over: false },
        YES
      )(b64(tx), put).then(() => null, thrown);
      /* RED WHEN: a transaction that is not the one put to this registry is paid for or sent as the registry's write. */
      expect(e?.nothingWasSent, JSON.stringify(tx)).toBe(true);
      expect(refusedLog).toEqual([]);
    }
  });
});

describe('A CALL THE WALLET COULD NOT GET READY IS SAID AS NOT SENT', () => {
  it('a wallet whose ledger, DUST, signing or finishing fails before the call is handed over sends nothing, undoes any fee, and says so', async () => {
    const tx = b64({ circuit: 'approve', to: ACCOUNT });
    const call = { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' } as const;
    const failing = (log: string[], where: 'ledger' | 'facade' | 'sign' | 'finish'): OwnWalletDoors => {
      const fail = async (): Promise<never> => {
        throw new Error(`the wallet's ${where} failed`);
      };
      if (where === 'ledger') return { ...aWallet(log), ledger: fail };
      return aWallet(log, undefined, [], () => {
        if (where === 'facade') throw new Error("the wallet's facade failed");
        return where === 'sign' ? { signRecipe: fail } : { finalizeRecipe: fail };
      });
    };
    for (const where of ['ledger', 'facade', 'sign', 'finish'] as const) {
      const log: string[] = [];
      const e = await straightFromTheOwnWallet(
        () => failing(log, where),
        () => true,
        { over: false },
        YES
      )(tx, call).then(
        () => null,
        (x: unknown) => x
      );
      /* RED WHEN: a call that never reached the network is said as maybe sent, so its payment is held as on its way. */
      expect(e === null ? undefined : thrown(e).nothingWasSent, where).toBe(true);
      expect(log, where).not.toContain('sent');
      /* RED WHEN: a fee whose signing failed is left booked, or one whose finishing failed is given back a second time. */
      if (where === 'sign') expect(log, where).toContain('fee undone');
      if (where === 'finish') expect(log, where).not.toContain('fee undone');
    }
  });
});
