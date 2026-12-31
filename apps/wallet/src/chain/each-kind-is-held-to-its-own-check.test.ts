/** Each kind of transaction the wallet sends is held to what that kind must be before anyone is asked for its fee. */
import { finishedFrom } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { aCoinPaid, callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import type { ChainCall } from 'vaults-web-shared/hand-over.js';
import { describe, expect, it, vi } from 'vitest';

import { ownWalletOverAFacade } from './own-wallet-over-a-facade.test-support.js';
import { sentFromTheOwnWallet } from './sent-straight-to-the-chain.js';
import { arrivesFinished, notWhatIsSentRefusal } from './what-is-sent-straight.js';

const ACCOUNT = 'ac'.repeat(32);
const VAULT = 'fa'.repeat(32);
const key = { tag: 'schnorr' as const, value: 'ab'.repeat(32) };
const committee = { committee: [key], threshold: 1 };
const onChain = {
  shape: 'committee' as const,
  committee: [key],
  threshold: 1,
  counter: 0n,
  hasDuplicateMembers: false
};

describe('A TRANSACTION THAT IS NOT WHAT ITS STEP SENDS', () => {
  /* One approval on the company's account: no other kind may pass as it, and it passes as none of them. */
  const approval = callsIn([[ACCOUNT, 'approve']]);
  const kinds: readonly (readonly [ChainCall, RegExp])[] = [
    [
      { kind: 'deposit', contract: VAULT, circuit: 'deposit', account: ACCOUNT },
      /something other than this vault's deposit/u
    ],
    [
      { kind: 'public-deposit', contract: VAULT, circuit: 'depositUnshielded', expect: { addressOf: () => '' } },
      /this company's public deposit into this vault/u
    ],
    [
      {
        kind: 'account-deploy',
        contract: ACCOUNT,
        circuit: 'deploy',
        expect: { foundingKey: key, verifierKeys: new Map(), circuits: [], expectedState: new Uint8Array() }
      },
      /something other than deploy a contract/u
    ],
    [
      {
        kind: 'creation-step',
        contract: ACCOUNT,
        circuit: 'insert',
        expect: {
          account: ACCOUNT,
          step: 1,
          foundingKey: key,
          expectedDataToSign: new Uint8Array(),
          verify: () => true
        }
      },
      /step 2 of this company's account's creation/u
    ],
    [
      {
        kind: 'vault-deploy',
        contract: VAULT,
        circuit: 'deploy',
        expect: {
          account: ACCOUNT,
          holders: committee,
          verifierKeys: new Map(),
          startingLedgerOf: () => {
            throw new Error('no vault is read here');
          }
        }
      },
      /a new vault for this company/u
    ],
    [
      {
        kind: 'committee-change',
        contract: ACCOUNT,
        circuit: 'committee',
        expect: { address: ACCOUNT, to: committee, onChain, contract: 'account' }
      },
      /the company's account's committee changed/u
    ]
  ];
  for (const [expected, says] of kinds) {
    it(`${expected.kind}: an approval in its place is refused in that kind's own words`, () => {
      /* RED WHEN: the wallet hands a payer, or sends, something else than this kind of step makes. */
      expect(notWhatIsSentRefusal(approval, expected)).toMatch(says);
    });
  }

  it('a private deposit that names no company account for its vault is refused', () => {
    expect(notWhatIsSentRefusal(approval, { kind: 'deposit', contract: VAULT, circuit: 'deposit' })).toMatch(
      /names no company account/u
    );
  });

  it('only a deposit reaches the send finished: every other kind is bound by the send itself', () => {
    /* RED WHEN: a proven call is taken as finished, so a payer is handed one whose deadline it can move. */
    expect(kinds.filter(([k]) => arrivesFinished(k)).map(([k]) => k.kind)).toEqual(['deposit', 'public-deposit']);
    expect(arrivesFinished({ kind: 'account-call', contract: ACCOUNT, circuit: 'approve' })).toBe(false);
  });
});

describe('A FINISHED PRIVATE DEPOSIT THAT SHOWS ITS MONEY', () => {
  it('reaches no fee payer and no network, whoever would pay', async () => {
    /* The deposit creates the coin and nothing pays for it privately, so its token and amount stand in public. */
    const open = callsIn([[VAULT, 'deposit']], { guaranteedOffer: aCoinPaid(40n, VAULT, 0, '5e'.repeat(32)) });
    const finished = finishedFrom(open.bind().serialize());
    const sponsor = vi.fn(async (): Promise<never> => {
      throw new Error('the payer was asked');
    });
    const facade = vi.fn(async (): Promise<never> => {
      throw new Error('the wallet was opened');
    });
    const sent = sentFromTheOwnWallet(
      ownWalletOverAFacade({
        ledger: async () => ({ Transaction: { deserialize: () => finished } }),
        facade,
        signSegment: () => vi.fn()
      }),
      Buffer.from(finished.serialize()).toString('base64'),
      { kind: 'deposit', contract: VAULT, circuit: 'deposit', account: ACCOUNT },
      () => true,
      { over: false },
      { sponsor }
    );
    /* RED WHEN: a payer can read what a private deposit puts in, because its check runs after the payer is asked. */
    await expect(sent).rejects.toMatchObject({
      nothingWasSent: true,
      message: expect.stringMatching(/could have seen which token it moves and how much/u)
    });
    expect(sponsor).not.toHaveBeenCalled();
    expect(facade).not.toHaveBeenCalled();
  });
});
