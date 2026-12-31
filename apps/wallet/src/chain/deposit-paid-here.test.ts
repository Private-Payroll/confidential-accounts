import * as L from '@midnightntwrk/ledger-v9';
import { InsufficientFundsError as BalancerInsufficientFunds } from '@midnightntwrk/wallet-sdk/capabilities/balancer';
import { WalletError } from '@midnightntwrk/wallet-sdk/dust/v2';
import { Effect, Predicate } from 'effect';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type AClaim, type Call, callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import { facadeOf } from './a-facade-for-balancing.test-support.js';
import { BalanceRefused, saysNotEnough, shortOf } from './balance-refused.js';
import { CHAIN_WOULD_NOT_ANSWER, ChainUnread } from './chain-read-wait.js';
import { heldAlone } from './coins-in-hand.js';
import { type BalanceDoors, payForTheDeposit, PRIVATE_DEPOSIT_TOKEN_KINDS } from './deposit-paid-here.js';
import {
  type LedgerForBalancing,
  readTheDeposit,
  type TakenByTheDeposit,
  type UnboundTransactionLike
} from './deposit-read.js';

/** What the facade is asked to balance with: when, and which kinds of token; none named means every kind, as the SDK reads it. */
type BalanceOptions = { readonly ttl: Date; readonly tokenKindsToBalance?: 'all' | readonly string[] };
const kindsOf = (o: BalanceOptions): string =>
  o.tokenKindsToBalance === undefined || o.tokenKindsToBalance === 'all'
    ? 'dust,shielded,unshielded'
    : o.tokenKindsToBalance.join(',');

const VAULT = '54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e';
const OTHER = 'dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8';
const ACCOUNT = 'c0'.repeat(32);
const GBP = 'ab'.repeat(32);
const NIGHT = '00'.repeat(32);
const TX = toBase64(new Uint8Array([1, 2, 3]));
const WHERE = { vault: VAULT, account: ACCOUNT };
const PRIVATELY: TakenByTheDeposit = { kind: 'private', token: GBP, amount: 1000n };
const PUBLICLY: TakenByTheDeposit = { kind: 'public', token: NIGHT, amount: 700n };

/** A transaction as the ledger hands one back, reduced to what the wallet reads. */
const intoTheVault = { inputs: [], outputs: [{ contractAddress: VAULT }], transients: [] };
const txOf = (
  actions: unknown[],
  imbalances: [{ tag: string; raw?: string }, bigint][],
  segments: number[] = [1],
  shape: Partial<UnboundTransactionLike> = {}
): UnboundTransactionLike => ({
  intents: new Map(segments.map((s) => [s, { actions }])),
  imbalances: (segment: number) => new Map(segment === 0 ? imbalances : []),
  guaranteedOffer: intoTheVault,
  serialize: () => new Uint8Array([7]),
  ...shape
});
const ledgerReturning = (tx: unknown): LedgerForBalancing & { asked: unknown[][] } => {
  const asked: unknown[][] = [];
  return {
    asked,
    Transaction: {
      deserialize: (...args: unknown[]) => {
        asked.push(args);
        return tx;
      }
    }
  };
};
/** A call as the ledger hands one back, reduced to what the wallet reads. */
const aCall = (address: string, entryPoint: string) => ({
  address,
  entryPoint,
  communicationCommitment: '0c'.repeat(33)
});
const deposit = aCall(VAULT, 'deposit');
const refusal = (fn: () => unknown): string => {
  try {
    fn();
    return 'accepted';
  } catch (e) {
    return e instanceof BalanceRefused ? e.message : `threw ${String(e)}`;
  }
};

describe('WHAT THE WALLET READS FROM THE DEPOSIT IT BUILT', () => {
  it('reads the bytes as a PROVEN, UNBOUND transaction and nothing else', () => {
    const ledger = ledgerReturning(txOf([deposit], [[{ tag: 'shielded', raw: GBP }, -1000n]]));
    readTheDeposit(ledger, TX, WHERE);
    expect(ledger.asked[0]!.slice(0, 3)).toEqual(['signature', 'proof', 'pre-binding']);
    expect(ledger.asked[0]![3]).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('what it takes is what the transaction consumes beyond what it supplies, and never its DUST fee', () => {
    const { takes } = readTheDeposit(
      ledgerReturning(
        txOf(
          [deposit],
          [
            [{ tag: 'shielded', raw: GBP }, -1000n],
            [{ tag: 'dust' }, -999n],
            [{ tag: 'shielded', raw: 'cd'.repeat(32) }, 0n],
            [{ tag: 'shielded', raw: 'ef'.repeat(32) }, 7n]
          ]
        )
      ),
      TX,
      WHERE
    );
    expect(takes).toEqual({ token: GBP, amount: 1000n, kind: 'private' });
  });

  it('A COIN FOR ANYONE BUT THE VAULT IS REFUSED, AND SO IS PUBLIC MONEY, A SPEND OF ITS OWN, OR A SECOND COIN', () => {
    const owes: [{ tag: string; raw?: string }, bigint][] = [[{ tag: 'shielded', raw: GBP }, -1000n]];
    const read = (shape: Partial<UnboundTransactionLike>, imbalances = owes) =>
      refusal(() => readTheDeposit(ledgerReturning(txOf([deposit], imbalances, [1], shape)), TX, WHERE));
    /* A coin for somebody else, beside the deposit, paid for by this wallet. */
    expect(
      read({ guaranteedOffer: { inputs: [], transients: [], outputs: [{ contractAddress: VAULT }, {}] } })
    ).toMatch(/creates a coin for someone other than the vault/u);
    expect(
      read({ fallibleOffer: new Map([[1, { inputs: [], transients: [], outputs: [{ contractAddress: OTHER }] }]]) })
    ).toMatch(/creates a coin for someone other than the vault/u);
    expect(
      read({
        guaranteedOffer: {
          inputs: [],
          transients: [],
          outputs: [{ contractAddress: VAULT }, { contractAddress: VAULT }]
        }
      })
    ).toMatch(/creates 2 coins/u);
    expect(read({ guaranteedOffer: undefined })).toMatch(/creates 0 coins/u);
    expect(read({ guaranteedOffer: { inputs: [{}], transients: [], outputs: [{ contractAddress: VAULT }] } })).toMatch(
      /spends coins of its own/u
    );
    expect(read({ guaranteedOffer: { inputs: [], transients: [{}], outputs: [{ contractAddress: VAULT }] } })).toMatch(
      /spends coins of its own/u
    );
    expect(
      read({
        intents: new Map([[1, { actions: [deposit], guaranteedUnshieldedOffer: { inputs: [], outputs: [{}] } }]])
      })
    ).toMatch(/moves public money/u);
    expect(
      read({ intents: new Map([[1, { actions: [deposit], fallibleUnshieldedOffer: { inputs: [{}], outputs: [] } }]]) })
    ).toMatch(/moves public money/u);
    expect(read({}, [[{ tag: 'unshielded', raw: NIGHT }, -5n]])).toMatch(/needs public money/u);
    expect(read({}, [...owes, [{ tag: 'shielded', raw: 'cd'.repeat(32) }, -1n]])).toMatch(
      /more than one kind of token/u
    );
    /* The vault's address in another spelling, and empty public offers, are the deposit itself. */
    expect(
      read({
        guaranteedOffer: { inputs: [], transients: [], outputs: [{ contractAddress: VAULT.toUpperCase() }] },
        intents: new Map([[1, { actions: [deposit], guaranteedUnshieldedOffer: { inputs: [], outputs: [] } }]])
      })
    ).toBe('accepted');
  });

  it('A CALL INTO ANYTHING BUT THE NAMED VAULT IS REFUSED, AND SO IS A DEPLOY OR A RULES CHANGE', () => {
    const owes: [{ tag: string; raw?: string }, bigint][] = [[{ tag: 'shielded', raw: GBP }, -1n]];
    expect(refusal(() => readTheDeposit(ledgerReturning(txOf([aCall(OTHER, 'deposit')], owes)), TX, WHERE))).toMatch(
      /calls a contract other than the vault it names/u
    );
    expect(refusal(() => readTheDeposit(ledgerReturning(txOf([deposit, aCall(OTHER, 'x')], owes)), TX, WHERE))).toMatch(
      /other than the vault/u
    );
    expect(refusal(() => readTheDeposit(ledgerReturning(txOf([{ initialState: {} }], owes)), TX, WHERE))).toMatch(
      /deploys one or changes one's rules/u
    );
    expect(
      refusal(() => readTheDeposit(ledgerReturning(txOf([{ address: VAULT, updates: [] }], owes)), TX, WHERE))
    ).toMatch(/deploys one or changes one's rules/u);
    /* The same vault spelled another way is the same vault. */
    expect(
      refusal(() => readTheDeposit(ledgerReturning(txOf([aCall(VAULT.toUpperCase(), 'deposit')], owes)), TX, WHERE))
    ).toBe('accepted');
  });

  it("THE VAULT'S OWN CALL INTO ANOTHER CONTRACT, CLAIMED IN ITS PROOF, IS PART OF THE DEPOSIT, ONCE; A CALL CLAIMED AS ANOTHER CIRCUIT, A SECOND TIME, OR ONLY BY ANOTHER CONTRACT IS REFUSED", () => {
    const owes: [{ tag: string; raw?: string }, bigint][] = [[{ tag: 'shielded', raw: GBP }, -1n]];
    const other = /calls a contract other than the vault it names/u;
    const depositClaiming = (claims: AClaim[]): Call => [VAULT, 'deposit', { claims }];
    const count: Call = [ACCOUNT, 'removalCount'];
    /* Built by the ledger, so each claim and commitment has the shape a real transaction carries. */
    const read = (calls: Call[]) => {
      const [intent] = callsIn(calls).intents?.values() ?? [];
      return refusal(() => readTheDeposit(ledgerReturning(txOf([...(intent?.actions ?? [])], owes)), TX, WHERE));
    };
    /* RED WHEN: a deposit whose vault reads its account is refused, so no private deposit is ever paid. */
    expect(read([depositClaiming([{ of: 1 }]), count])).toBe('accepted');
    /* RED WHEN: a call the vault's proof does not claim is taken as the vault's own. */
    expect(read([depositClaiming([]), count])).toMatch(other);
    /* RED WHEN: a call is taken on a claim that names another circuit with the same commitment. */
    expect(read([depositClaiming([{ of: 1, circuit: 'recordPaymentFromVault' }]), count])).toMatch(other);
    /* RED WHEN: one claim lets a second call with the same contract, circuit and commitment through. */
    expect(read([depositClaiming([{ of: 1 }]), count, [ACCOUNT, 'removalCount', { commitmentOf: 1 }]])).toMatch(other);
    /* RED WHEN: a call claimed only by a contract the vault called is taken as the vault's own. */
    const relayed: Call = [ACCOUNT, 'removalCount', { claims: [{ of: 2 }] }];
    expect(read([depositClaiming([{ of: 1 }]), relayed, ['c3'.repeat(32), 'x']])).toMatch(other);
    const notTheDeposit = /calls something other than this vault's deposit into the company's own account/u;
    /* RED WHEN: a claimed call at a contract other than the company's own account is paid for as part of its deposit. */
    expect(read([depositClaiming([{ of: 1, address: OTHER }]), [OTHER, 'removalCount']])).toMatch(notTheDeposit);
    /* RED WHEN: a private coin into the vault is paid for through a vault circuit other than its deposit. */
    expect(read([[VAULT, 'payout']])).toMatch(notTheDeposit);
  });

  it('a transaction that calls nothing, or needs nothing from this wallet, is refused', () => {
    expect(
      refusal(() => readTheDeposit(ledgerReturning(txOf([], [[{ tag: 'shielded', raw: GBP }, -1n]])), TX, WHERE))
    ).toMatch(/calls nothing/u);
    expect(refusal(() => readTheDeposit(ledgerReturning({ imbalances: () => new Map() }), TX, WHERE))).toMatch(
      /calls nothing/u
    );
    expect(
      refusal(() => readTheDeposit(ledgerReturning(txOf([deposit], [[{ tag: 'dust' }, -9n]])), TX, WHERE))
    ).toMatch(/needs nothing from this wallet/u);
  });

  it('with the real ledger: bytes that are not a proven transaction are refused, and so is an unproven deploy', () => {
    const real: LedgerForBalancing = L;
    expect(refusal(() => readTheDeposit(real, TX, WHERE))).toMatch(/could not read the deposit it built/u);
    const deploy = L.Transaction.fromParts(
      'undeployed',
      undefined,
      undefined,
      L.Intent.new(new Date(Date.now() + 60_000)).addDeploy(new L.ContractDeploy(new L.ContractState()))
    );
    expect(refusal(() => readTheDeposit(real, toBase64(deploy.serialize()), WHERE))).toMatch(
      /could not read the deposit it built/u
    );
  });
});

const doorsWith = (facade: Record<string, unknown>, log: string[]): BalanceDoors => ({
  facade: async () =>
    facadeOf({
      adoptTransaction: (_bytes: Uint8Array, stage: string) => `${stage} handle`,
      balanceUnboundTransaction: async (_t: unknown, options: BalanceOptions) => {
        log.push(`balance ${kindsOf(options)} ttl=${options.ttl.getTime()}`);
        return 'recipe';
      },
      signRecipe: async (r: unknown) => {
        log.push(`sign ${String(r)}`);
        return 'signed';
      },
      finalizeRecipe: async (r: unknown) => {
        log.push(`finish ${String(r)}`);
        return { serialize: () => new Uint8Array([9, 9]) };
      },
      revert: async (r: unknown) => {
        log.push(`revert ${String(r)}`);
      },
      ...facade
    }),
  untilRead: async () => undefined,
  inHand: heldAlone,
  signSegment: vi.fn<BalanceDoors['signSegment']>(),
  now: () => 1_000
});

describe('THE PRESS', () => {
  const tx = txOf([deposit], [[{ tag: 'shielded', raw: GBP }, -1000n]]);

  it('balances the shielded leg ONLY, signs, finishes, and hands back the bytes', async () => {
    const log: string[] = [];
    expect(await payForTheDeposit(doorsWith({}, log), tx, PRIVATELY)).toMatchObject({
      finished: toBase64(new Uint8Array([9, 9]))
    });
    expect(log).toEqual(['balance shielded ttl=1201000', 'sign recipe', 'finish signed']);
    expect([...PRIVATE_DEPOSIT_TOKEN_KINDS]).toEqual(['shielded']);
  });

  it("A PRIVATE DEPOSIT NEVER SPENDS THE PERSON'S PUBLIC NIGHT OR DUST: it is balanced from private coins alone", async () => {
    /* The facade balances every kind of token a balance does not name. This one holds the person's coins of each kind
     * and spends from every kind the balance is asked for. */
    const held: Record<string, bigint> = { shielded: 5_000n, unshielded: 5_000n, dust: 5_000n };
    const facade = {
      balanceUnboundTransaction: async (_t: unknown, o: BalanceOptions) => {
        for (const kind of kindsOf(o).split(',')) held[kind] = held[kind]! - 1_000n;
        return 'recipe';
      }
    };
    await payForTheDeposit(doorsWith(facade, []), tx, PRIVATELY);
    /* RED WHEN: the private deposit's balance names no token kinds, or names the public one or DUST. */
    expect(held).toEqual({ shielded: 4_000n, unshielded: 5_000n, dust: 5_000n });
  });

  it('a signature or a finish that fails lets the booking go, and the failure is the one reported', async () => {
    for (const broken of [
      {
        signRecipe: async () => {
          throw new Error('no signature');
        }
      },
      {
        finalizeRecipe: async () => {
          throw new Error('no proof');
        }
      }
    ]) {
      const log: string[] = [];
      await expect(payForTheDeposit(doorsWith(broken, log), tx, PRIVATELY)).rejects.toThrow(/no (signature|proof)/u);
      expect(log.at(-1)).toBe('revert recipe');
    }
    const log: string[] = [];
    await expect(
      payForTheDeposit(
        doorsWith(
          {
            finalizeRecipe: async () => {
              throw new Error('no proof');
            },
            revert: async () => {
              log.push('revert failed');
              throw new Error('cannot let go');
            }
          },
          log
        ),
        tx,
        PRIVATELY
      )
    ).rejects.toThrow('no proof');
    expect(log).toContain('revert failed');
  });

  it('a balance that fails books nothing, so nothing is let go', async () => {
    const log: string[] = [];
    await expect(
      payForTheDeposit(
        doorsWith(
          {
            balanceUnboundTransaction: async () => {
              throw new Error('not enough');
            }
          },
          log
        ),
        tx,
        PRIVATELY
      )
    ).rejects.toThrow('not enough');
    expect(log).toEqual([]);
  });
});

describe('THE WALLET READS THE CHAIN BEFORE IT PAYS', () => {
  const tx = txOf([deposit], [[{ tag: 'shielded', raw: GBP }, -1000n]]);

  it('THE PART THAT PAYS, AND NOT THE OTHER, BEFORE ANYTHING IS BALANCED', async () => {
    const log: string[] = [];
    const untilRead: BalanceDoors['untilRead'] = async (parts) => void log.push(`read ${parts.join(',')}`);
    await payForTheDeposit({ ...doorsWith({}, log), untilRead }, tx, PRIVATELY);
    await payForTheDeposit({ ...doorsWith({}, log), untilRead, ownPublicAddress: () => 'me' }, tx, PUBLICLY).catch(
      () => undefined
    );
    /* RED WHEN: a deposit is balanced before its own coins are read, or waits on the coins that do not pay. */
    expect(log.filter((step) => /^(read|balance)/u.test(step)).map((step) => step.split(' ttl')[0])).toEqual([
      'read shielded',
      'balance shielded',
      'read unshielded',
      'balance unshielded'
    ]);
  });

  it('AND PAYS NOTHING, BOOKS NOTHING AND SAYS WHY WHERE IT COULD NOT', async () => {
    const log: string[] = [];
    const untilRead = () => Promise.reject(new ChainUnread(CHAIN_WOULD_NOT_ANSWER));
    const refused = await payForTheDeposit({ ...doorsWith({}, log), untilRead }, tx, PRIVATELY).catch(
      (e: unknown) => e
    );
    /* RED WHEN: a wallet that never reached the chain goes on to balance, or the person is not told that nothing was paid. */
    expect(refused).toBeInstanceOf(BalanceRefused);
    expect(messageOf(refused)).toMatch(
      /^this wallet could not reach the network.*try again later\. Nothing has been paid\.$/u
    );
    expect(log).toEqual([]);
  });

  it('says it holds too little only when the SDK said so, however that arrives', async () => {
    const notEnough = new WalletError.InsufficientFundsError({ message: 'Insufficient funds', tokenType: 'dust' });
    /* The SDK's own failure as the wallet's parts hand it to a promise: wrapped by Effect, with no tag of its own. */
    const asTheWalletThrowsIt = await Effect.runPromise(Effect.fail(notEnough)).then(
      () => null,
      (e: unknown) => e
    );
    expect(Predicate.isTagged(asTheWalletThrowsIt, 'Wallet.InsufficientFunds')).toBe(false);
    const cases: [unknown, boolean][] = [
      [asTheWalletThrowsIt, true],
      [notEnough, true],
      [new BalancerInsufficientFunds('dust'), true],
      [new Error('wrapped', { cause: notEnough }), true],
      [
        new AggregateError(
          [asTheWalletThrowsIt, new Error('the give-back failed')],
          'the payment and its give-back failed'
        ),
        true
      ],
      [new AggregateError([new Error('the give-back failed'), new Error('another')], 'both failed'), false],
      [{ name: '(FiberFailure) Wallet.InsufficientFunds' }, false],
      [new ChainUnread('x'), false],
      [new Error('Insufficient funds'), false],
      [new BalanceRefused('this wallet could not read its own public address'), false],
      [new Error('the proof would not build'), false],
      ['a string', false]
    ];
    for (const [e, says] of cases) {
      /* RED WHEN: any other failure is told as too little money, or the SDK's own not-enough is missed where it arrives wrapped, in a cause or in an aggregate's list of errors. */
      expect(saysNotEnough(e), messageOf(e)).toBe(says);
    }
    const short = Object.assign(
      new WalletError.InsufficientFundsError({ message: 'Insufficient funds', tokenType: 'aa' }),
      { amount: 5n }
    );
    /* RED WHEN: which token is short, and by how much, is lost where the SDK's own error arrives wrapped. */
    expect(shortOf(new Error('the balancing stopped', { cause: short }))).toEqual({ token: 'aa', amount: '5' });
    expect(shortOf(new BalancerInsufficientFunds('bb'))).toEqual({ token: 'bb', amount: '' });
  });
});
