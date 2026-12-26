/* The wallet pays a public deposit only as it showed it, and pays nothing else publicly: what it reads, what it
   balances on the press, and the check of what it added before anything is signed, each driven over a transaction's shape. */
import * as L from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { of } from 'rxjs';
import { toBase64 } from 'vaults-core/core/base64-bytes.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { describe, expect, it, vi } from 'vitest';

import { facadeOf } from './a-facade-for-balancing.test-support.js';
import { whyThePublicBalancingIsNotWhatWasApproved } from './a-public-deposit-read-for-itself.js';
import { BalanceRefused, NoOneCoinCovers } from './balance-refused.js';
import type { BalanceDoors, LedgerForBalancing, UnboundTransactionLike } from './deposit-paid-here.js';
import {
  payForTheDeposit,
  PRIVATE_DEPOSIT_TOKEN_KINDS,
  PUBLIC_DEPOSIT_TOKEN_KINDS,
  readTheDeposit,
  type TakenByTheDeposit
} from './deposit-paid-here.js';

const VAULT = '54ef954a25aefff8e1675af10a852ef29d5de5c63a51b64b978bf7bd0eaeca4e';
const TOKEN = 'cd'.repeat(32);
const OTHER = 'ef'.repeat(32);
const ME = '46'.repeat(32);
const STRANGER = '33'.repeat(32);
const TX = toBase64(new Uint8Array([1, 2, 3]));
const WHERE = { vault: VAULT, account: 'c0'.repeat(32) };
const TAKES: TakenByTheDeposit = { kind: 'public', token: TOKEN, amount: 700n };
const COMMITMENT = '0c'.repeat(33);

const effects = (over: Record<string, unknown> = {}) => ({
  claimedNullifiers: [],
  claimedShieldedReceives: [],
  claimedShieldedSpends: [],
  claimedContractCalls: [],
  shieldedMints: new Map(),
  unshieldedMints: new Map(),
  unshieldedOutputs: new Map(),
  claimedUnshieldedSpends: new Map(),
  unshieldedInputs: new Map([[{ tag: 'unshielded', raw: TOKEN }, 700n]]),
  ...over
});
/** A public deposit as the ledger hands one back: one call, no coin, owing 700 of the token in the guaranteed part. */
const publicDeposit = (
  over: {
    call?: Record<string, unknown>;
    actions?: unknown[];
    shape?: Partial<UnboundTransactionLike>;
    owed?: [{ tag: string; raw?: string }, bigint][];
  } = {}
): UnboundTransactionLike => ({
  intents: new Map([
    [
      5,
      {
        actions: over.actions ?? [
          {
            address: VAULT,
            entryPoint: 'depositUnshielded',
            communicationCommitment: COMMITMENT,
            guaranteedTranscript: { effects: effects() },
            ...over.call
          }
        ]
      }
    ]
  ]),
  imbalances: (segment: number) =>
    new Map(
      segment === 0
        ? (over.owed ?? [
            [{ tag: 'unshielded', raw: TOKEN }, -700n],
            [{ tag: 'dust' }, -3n]
          ])
        : []
    ),
  serialize: () => new Uint8Array([1, 2, 3]),
  ...over.shape
});
const ledgerReturning = (tx: unknown): LedgerForBalancing => ({ Transaction: { deserialize: () => tx } });
const refusal = (fn: () => unknown): string => {
  try {
    fn();
    return 'accepted';
  } catch (e) {
    return e instanceof BalanceRefused ? e.message : `threw ${String(e)}`;
  }
};

describe('WHAT THE WALLET READS FROM THE PUBLIC DEPOSIT IT BUILT', () => {
  it('NAMES ONE PUBLIC TOKEN AND ITS AMOUNT AS LEAVING THIS WALLET, READ FROM THE TRANSACTION', () => {
    const read = readTheDeposit(ledgerReturning(publicDeposit()), TX, WHERE);
    /* RED WHEN: a public deposit is read as private, or its token or amount are taken from anywhere but the call's own effects. */
    expect(read.takes).toEqual(TAKES);
  });

  it('REFUSES A PUBLIC DEPOSIT THAT ASKS FOR ANYTHING MORE, OR OWES ANYTHING ELSE', () => {
    const one = {
      address: VAULT,
      entryPoint: 'depositUnshielded',
      communicationCommitment: COMMITMENT,
      guaranteedTranscript: { effects: effects() }
    };
    const cases: [string, UnboundTransactionLike, RegExp][] = [
      ['two calls', publicDeposit({ actions: [one, one] }), /calls the vault's public deposit more than once/],
      [
        'another contract',
        publicDeposit({ call: { address: 'ee'.repeat(32) } }),
        /calls a contract other than the vault/
      ],
      [
        'money paid out',
        publicDeposit({
          call: {
            guaranteedTranscript: {
              effects: effects({ unshieldedOutputs: new Map([[{ tag: 'unshielded', raw: TOKEN }, 1n]]) })
            }
          }
        }),
        /\(more-than-public\)/
      ],
      [
        'a coin claimed',
        publicDeposit({ call: { guaranteedTranscript: { effects: effects({ claimedShieldedSpends: ['c'] }) } } }),
        /\(more-than-public\)/
      ],
      [
        'a public coin claimed for someone',
        publicDeposit({
          call: { guaranteedTranscript: { effects: effects({ claimedUnshieldedSpends: new Map([[['t', 'a'], 1n]]) }) } }
        }),
        /\(more-than-public\)/
      ],
      [
        'two tokens',
        publicDeposit({
          call: {
            guaranteedTranscript: {
              effects: effects({
                unshieldedInputs: new Map([
                  [{ tag: 'unshielded', raw: TOKEN }, 700n],
                  [{ tag: 'unshielded', raw: OTHER }, 1n]
                ])
              })
            }
          }
        }),
        /\(not-one-token\)/
      ],
      [
        'owes more than the vault receives',
        publicDeposit({ owed: [[{ tag: 'unshielded', raw: TOKEN }, -701n]] }),
        /owes something other than what it puts into the vault/
      ],
      [
        'owes another token',
        publicDeposit({
          owed: [
            [{ tag: 'unshielded', raw: TOKEN }, -700n],
            [{ tag: 'unshielded', raw: OTHER }, -1n]
          ]
        }),
        /owes something other/
      ],
      [
        'owes private money',
        publicDeposit({
          owed: [
            [{ tag: 'unshielded', raw: TOKEN }, -700n],
            [{ tag: 'shielded', raw: OTHER }, -1n]
          ]
        }),
        /needs private money from this wallet as well/
      ],
      [
        'unreadable',
        publicDeposit({ call: { guaranteedTranscript: { effects: null } } }),
        /makes a call this wallet could not read/
      ],
      ['no transcript', publicDeposit({ call: { guaranteedTranscript: undefined } }), /\(unread\)/],
      [
        'a DUST registration riding along',
        publicDeposit({
          shape: { intents: new Map([[5, { actions: [one], dustActions: { spends: [], registrations: [{}] } }]]) }
        }),
        /also spends or registers DUST/
      ],
      [
        'a DUST spend riding along',
        publicDeposit({
          shape: { intents: new Map([[5, { actions: [one], dustActions: { spends: [{}], registrations: [] } }]]) }
        }),
        /also spends or registers DUST/
      ],
      [
        'a token minted',
        publicDeposit({
          call: { guaranteedTranscript: { effects: effects({ unshieldedMints: new Map([['d', 1n]]) }) } }
        }),
        /\(more-than-public\)/
      ],
      [
        'another contract called from it',
        publicDeposit({
          call: {
            guaranteedTranscript: { effects: effects({ claimedContractCalls: [[0n, 'x', 'y', new Uint8Array(33)]] }) }
          }
        }),
        /\(more-than-public\)/
      ],
      [
        'moves public money of its own',
        publicDeposit({
          shape: {
            intents: new Map([[5, { actions: [one], guaranteedUnshieldedOffer: { inputs: [], outputs: [1] } }]])
          }
        }),
        /moves public money/
      ]
    ];
    for (const [why, tx, says] of cases) {
      /* RED WHEN: the wallet shows a person a public deposit that pays for more than the vault receives. */
      expect(
        refusal(() => readTheDeposit(ledgerReturning(tx), TX, WHERE)),
        why
      ).toMatch(says);
    }
  });

  it('A CALL TO ANYTHING BUT THE PUBLIC DEPOSIT WITH NO COIN IS STILL REFUSED AS BEFORE', () => {
    const noCoin = publicDeposit({ call: { entryPoint: 'deposit' } });
    /* RED WHEN: the public reading swallows a private deposit that makes no coin. */
    expect(refusal(() => readTheDeposit(ledgerReturning(noCoin), TX, WHERE))).toMatch(/creates 0 coins in the vault/);
  });
});

/** A part of the wallet that has read the chain to the end. */
const aPartThatHasRead = {
  state: {
    subscribe: (o: { next: (s: unknown) => void }) => {
      o.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
      return { unsubscribe: () => undefined };
    }
  }
};

describe('THE PRESS, FOR A PUBLIC DEPOSIT', () => {
  const added = (
    outputs: { value: bigint; owner: string; type: string }[],
    inputs = [{ value: 1000n, type: TOKEN }]
  ) => ({ intents: new Map([[5, { guaranteedUnshieldedOffer: { inputs, outputs } }]]), imbalances: () => new Map() });
  const doorsWith = (recipe: unknown, log: string[], own: string | null = ME): BalanceDoors => ({
    ledger: async () => L,
    facade: async () =>
      facadeOf({
        state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
        adoptTransaction: (_bytes: Uint8Array, stage: string) => `${stage} handle`,
        balanceUnboundTransaction: async (
          _t: unknown,
          options: { tokenKindsToBalance?: 'all' | readonly string[] }
        ) => {
          const kinds = options.tokenKindsToBalance;
          log.push(`balance ${kinds === undefined || kinds === 'all' ? 'dust,shielded,unshielded' : kinds.join(',')}`);
          return recipe;
        },
        signRecipe: async () => {
          log.push('sign');
          return 'signed';
        },
        finalizeRecipe: async () => {
          log.push('finish');
          return { serialize: () => new Uint8Array([7]) };
        },
        revert: async () => {
          log.push('revert');
        },
        unshielded: aPartThatHasRead,
        shielded: aPartThatHasRead
      }),
    dustKeys: vi.fn<BalanceDoors['dustKeys']>(),
    signSegment: vi.fn<BalanceDoors['signSegment']>(),
    ...(own === null ? {} : { ownPublicAddress: () => own }),
    now: () => 1_000
  });

  it('BALANCES THE PUBLIC LEG ONLY, CHECKS WHAT IT ADDED, THEN SIGNS AND FINISHES', async () => {
    const log: string[] = [];
    const recipe = { type: 'UNBOUND_TRANSACTION', baseTransaction: added([{ value: 300n, owner: ME, type: TOKEN }]) };
    expect(await payForTheDeposit(doorsWith(recipe, log), publicDeposit(), TAKES)).toBe(toBase64(new Uint8Array([7])));
    /* RED WHEN: a public deposit is balanced in any kind but the public one, or signed before what was added is checked. */
    expect(log).toEqual(['balance unshielded', 'sign', 'finish']);
    expect([...PUBLIC_DEPOSIT_TOKEN_KINDS]).toEqual(['unshielded']);
    /* And a private deposit still balances only the private leg. */
    expect([...PRIVATE_DEPOSIT_TOKEN_KINDS]).toEqual(['shielded']);
    const privately: string[] = [];
    await payForTheDeposit(doorsWith('recipe', privately), publicDeposit(), { ...TAKES, kind: 'private' });
    expect(privately[0]).toBe('balance shielded');
  });

  it('SIGNS NOTHING, AND LETS THE BOOKING GO, WHEN WHAT IT ADDED IS NOT WHAT WAS SHOWN', async () => {
    const cases: [string, unknown][] = [
      ['change to a stranger', { baseTransaction: added([{ value: 300n, owner: STRANGER, type: TOKEN }]) }],
      ['more spent than shown', { baseTransaction: added([{ value: 299n, owner: ME, type: TOKEN }]) }],
      ['less spent than shown', { baseTransaction: added([{ value: 301n, owner: ME, type: TOKEN }]) }],
      [
        'another token spent',
        {
          baseTransaction: added(
            [{ value: 300n, owner: ME, type: TOKEN }],
            [
              { value: 1000n, type: TOKEN },
              { value: 5n, type: OTHER }
            ]
          )
        }
      ],
      [
        'a second transaction added',
        { baseTransaction: added([{ value: 300n, owner: ME, type: TOKEN }]), balancingTransaction: {} }
      ],
      [
        'DUST actions in what it would sign',
        {
          baseTransaction: {
            ...added([{ value: 300n, owner: ME, type: TOKEN }]),
            intents: new Map([
              [
                5,
                {
                  guaranteedUnshieldedOffer: {
                    inputs: [{ value: 1000n, type: TOKEN }],
                    outputs: [{ value: 300n, owner: ME, type: TOKEN }]
                  },
                  dustActions: { spends: [], registrations: [{}] }
                }
              ]
            ])
          }
        }
      ],
      [
        'a private coin in what it would sign',
        {
          baseTransaction: {
            ...added([{ value: 300n, owner: ME, type: TOKEN }]),
            guaranteedOffer: { inputs: [], outputs: [1] }
          }
        }
      ],
      ['nothing readable', { balancingTransaction: {} }]
    ];
    for (const [why, recipe] of cases) {
      const log: string[] = [];
      /* RED WHEN: the wallet signs a public payment it did not show, or keeps what it booked for it. */
      const refused = await payForTheDeposit(doorsWith(recipe, log), publicDeposit(), TAKES).then(
        () => null,
        (e: unknown) => e
      );
      expect(messageOf(refused), why).toMatch(/so it signed nothing\. Nothing has been paid\./);
      expect(log, why).toEqual(['balance unshielded', 'revert']);
    }
  });

  it('PAYS NOTHING PUBLICLY WITHOUT ITS OWN ADDRESS', async () => {
    const doors = doorsWith({}, [], null);
    const facade = vi.fn(doors.facade);
    await expect(payForTheDeposit({ ...doors, facade }, publicDeposit(), TAKES)).rejects.toBeInstanceOf(BalanceRefused);
    /* RED WHEN: the wallet starts balancing a public payment it cannot check. */
    expect(facade).not.toHaveBeenCalled();
  });

  it('SIGNS NOTHING THAT WOULD SPEND TWO COINS, WHICH THE CHAIN REFUSES, AND LETS THE BOOKING GO', async () => {
    const two = added(
      [{ value: 100n, owner: ME, type: TOKEN }],
      [
        { value: 400n, type: TOKEN },
        { value: 400n, type: TOKEN }
      ]
    );
    const log: string[] = [];
    const e = await payForTheDeposit(doorsWith({ baseTransaction: two }, log), publicDeposit(), TAKES).catch(
      (x: unknown) => x
    );
    /* RED WHEN: a deposit laid out for one coin is paid from two, so its fee is spent and the chain refuses it. */
    expect(e).toBeInstanceOf(NoOneCoinCovers);
    expect(e).toMatchObject({ token: TOKEN, amount: 700n });
    expect(log).toEqual(['balance unshielded', 'revert']);
  });

  it('THE CHECK ITSELF: ONLY CHANGE BACK TO THIS WALLET, AND EXACTLY THE AMOUNT SHOWN, NET', () => {
    expect(
      whyThePublicBalancingIsNotWhatWasApproved(
        { baseTransaction: added([{ value: 300n, owner: ME, type: TOKEN }]) },
        TAKES,
        ME
      )
    ).toBeNull();
    expect(
      whyThePublicBalancingIsNotWhatWasApproved(
        { baseTransaction: added([], [{ value: 700n, type: TOKEN }]) },
        TAKES,
        `0x${ME.toUpperCase()}`
      )
    ).toBeNull();
    expect(whyThePublicBalancingIsNotWhatWasApproved({ baseTransaction: added([]) }, TAKES, ME)).toMatch(
      /different public amount/
    );
  });
});
