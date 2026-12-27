/**
 * The fee is paid on a public deposit only when it puts one public token, a positive amount, into this vault from the
 * depositor's own money. Each refusal is driven over a transaction the ledger built, one part changed at a time.
 */
import * as L from '@midnightntwrk/ledger-v9';
import {
  aCoinPaid,
  aPublicSpend,
  type Beside,
  type Call,
  type CallEffects,
  callsIn,
  publicMoney,
  type Unproven
} from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import {
  type PublicDepositExpectations,
  refusalForDeposit,
  refusalForPublicDeposit
} from 'vaults-core/wiring/deposit-submission.js';
import { describe, expect, it } from 'vitest';

const VAULT = 'ab'.repeat(32);
const TOKEN = 'cd'.repeat(32);
const OTHER = 'ef'.repeat(32);
const keyOf = (n: number) => L.signatureVerifyingKey(L.signingKeyFromBip340(new Uint8Array(32).fill(n)));
const PAYER_KEY = keyOf(1);
const STRANGER_KEY = keyOf(2);
const PAYER = L.addressFromKey(PAYER_KEY);
const STRANGER = L.addressFromKey(STRANGER_KEY);
const EXPECT: PublicDepositExpectations = { vault: VAULT, addressOf: L.addressFromKey };

/** The depositor's coin of 1,000 in and 300 back to itself, as the wallet finishes a deposit of 700. */
const paidBy = (token = TOKEN, change: string = PAYER): L.UnshieldedOffer<L.SignatureEnabled> =>
  L.UnshieldedOffer.new([aPublicSpend(1000n, PAYER_KEY, token)], [{ value: 300n, owner: change, type: token }], []);

/** The vault's public deposit taking `amount` of `token`, with what else its transcripts carry. */
const depositing = (amount = 700n, token = TOKEN, effects: CallEffects = {}): Call => [
  VAULT,
  'depositUnshielded',
  { ...effects, guaranteed: { unshieldedInputs: publicMoney(amount, token), ...effects.guaranteed } }
];

/** A public deposit as the wallet finishes it: nothing owed but DUST. */
const finished = (beside: Beside = {}, call: Call = depositing()): Unproven =>
  callsIn([call], { guaranteedUnshieldedOffer: paidBy(), ...beside });

describe('A PUBLIC DEPOSIT, AS THE SERVICE READS IT', () => {
  it('TAKES EXACTLY ONE PUBLIC DEPOSIT OF ONE TOKEN INTO THIS VAULT, PAID BY THE DEPOSITOR, OWING ONLY DUST, WITHOUT BEING TOLD THE TOKEN OR THE AMOUNT', () => {
    /* RED WHEN: the service needs the page to name the token and the amount before it sends a public deposit. */
    expect(refusalForPublicDeposit(finished(), EXPECT)).toBeNull();
    const ofAnother = callsIn([depositing(700n, OTHER)], { guaranteedUnshieldedOffer: paidBy(OTHER) });
    expect(refusalForPublicDeposit(ofAnother, EXPECT)).toBeNull();
    /* And the private deposit's reader never takes it. */
    expect(refusalForDeposit(finished(), { vault: VAULT, account: 'c0'.repeat(32) })).toMatch(
      /moves public money as well/
    );
  });

  it('REFUSES EVERYTHING ELSE, SAYING NOTHING WAS SENT', () => {
    const asksMore = /asks for more than public money/;
    const oneToken = /exactly one public token, a positive amount of it/;
    const withEffects = (guaranteed: Partial<L.Effects>) => finished({}, depositing(700n, TOKEN, { guaranteed }));
    const cases: [string, Unproven, PublicDepositExpectations, RegExp][] = [
      [
        'another vault named',
        finished(),
        { ...EXPECT, vault: 'ee'.repeat(32) },
        /must call this vault's public deposit and nothing else/
      ],
      ['the private deposit called', finished({}, [VAULT, 'deposit']), EXPECT, /must call this vault's public deposit/],
      [
        'two calls',
        callsIn([depositing(350n), depositing(350n)], { guaranteedUnshieldedOffer: paidBy() }),
        EXPECT,
        /must call this vault's public deposit and nothing else/
      ],
      ['two sets of actions', finished({ secondIntent: true }), EXPECT, /exactly one set of actions/],
      [
        'a deploy',
        callsIn([], { guaranteedUnshieldedOffer: paidBy(), deploy: true }),
        EXPECT,
        /must call this vault's public deposit/
      ],
      ['the call pays money out', withEffects({ unshieldedOutputs: publicMoney(1n, TOKEN) }), EXPECT, asksMore],
      ['the call takes a coin', withEffects({ claimedShieldedReceives: ['cc'.repeat(32)] }), EXPECT, asksMore],
      ['the call mints', withEffects({ unshieldedMints: new Map([['dd'.repeat(32), 1n]]) }), EXPECT, asksMore],
      [
        'the call claims a public coin to someone',
        withEffects({
          claimedUnshieldedSpends: new Map([
            [
              [
                { tag: 'unshielded', raw: TOKEN },
                { tag: 'user', address: PAYER }
              ],
              1n
            ]
          ])
        }),
        EXPECT,
        asksMore
      ],
      [
        'the call asks for two tokens',
        withEffects({ unshieldedInputs: new Map([...publicMoney(700n, TOKEN), ...publicMoney(1n, OTHER)]) }),
        EXPECT,
        oneToken
      ],
      ['an amount of nothing', finished({}, depositing(0n)), EXPECT, oneToken],
      ['no token at all', withEffects({ unshieldedInputs: new Map() }), EXPECT, oneToken],
      [
        'split over both parts',
        finished({}, depositing(699n, TOKEN, { fallible: { unshieldedInputs: publicMoney(1n, TOKEN) } })),
        EXPECT,
        /split across two parts/
      ],
      ['no transcript', finished({}, [VAULT, 'depositUnshielded', { guaranteed: null }]), EXPECT, /could not be read/],
      ['a private coin as well', finished({ guaranteedOffer: aCoinPaid(1n) }), EXPECT, /moves private money as well/],
      [
        'a private coin in a fallible part',
        finished({ fallibleOffer: aCoinPaid(1n, undefined, 1) }),
        EXPECT,
        /moves private money as well/
      ],
      [
        "owing in the intent's own part",
        finished({
          fallibleUnshieldedOffer: L.UnshieldedOffer.new([], [{ value: 1n, owner: PAYER, type: TOKEN }], [])
        }),
        EXPECT,
        /does not balance in its own money/
      ],
      ['a fee paid elsewhere', finished({ dustRegistered: true }), EXPECT, /already pays a network fee/],
      ['nobody pays for it', callsIn([depositing()]), EXPECT, /nobody's public money pays for it/],
      [
        'change to a stranger',
        finished({ guaranteedUnshieldedOffer: paidBy(TOKEN, STRANGER) }),
        EXPECT,
        /pays public money to someone other than the vault/
      ],
      ['it does not balance', finished({}, depositing(701n)), EXPECT, /does not balance in its own money/]
    ];
    for (const [why, tx, expect_, says] of cases) {
      const refusal = refusalForPublicDeposit(tx, expect_);
      /* RED WHEN: the service pays the fee on a public deposit of nothing, of two tokens, split so half can be refused, or not into this vault. */
      expect(refusal, why).toMatch(says);
      expect(refusal, why).toMatch(/Nothing was sent/);
    }
  });
});
