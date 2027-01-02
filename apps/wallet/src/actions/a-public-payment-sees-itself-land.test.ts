import {
  behindAt,
  builder,
  indexerOf,
  serviceFrom,
  VAULT,
  view,
  walletReadsTheVault
} from 'vaults-web-shared/vault-operation.test-support.js';
import { payPubliclyFromCompanyVault } from 'vaults-web-shared/vault-public-payout.js';
import { describe, expect, it } from 'vitest';

import {
  ACCOUNT,
  aChainServing,
  aCompanyOfOneSeat,
  aDirectoryWith,
  aOneOffPaymentReach,
  aStepContext,
  intent,
  judgesServing
} from './a-company-reach.test-support.js';
import { payDoorsFor } from './one-off-payment-doors.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';

/* The wallet reads the account's record of payments once for a whole action, so a payment made in that action is never in
 * it. A public payment is looked for in the account as it stands now. */

const NOW_MS = 1_800_000_000_000;
const TOKEN = '00'.repeat(32);
const LEAVES = ['0d'.repeat(32), '0e'.repeat(32)] as const;

const paying = (leaf: string) => {
  const payment = {
    index: 0,
    kind: 'unshielded' as const,
    payee: 'mn_addr_x',
    token: TOKEN,
    amount: '250',
    blinding: '0b'.repeat(32),
    nonce: '0c'.repeat(32),
    leaf,
    path: [],
    paid: false
  };
  return {
    payment,
    order: {
      asset: TOKEN,
      form: 'unshielded' as const,
      symbol: 'NIGHT',
      vault: VAULT,
      proposal: '0f'.repeat(32),
      salt: '5a'.repeat(32),
      root: '9a'.repeat(32),
      payees: '2',
      opensAt: '1799999000',
      closesAt: '1800009000',
      payments: [payment]
    }
  };
};

describe('a public payment is seen to land over the record of payments the wallet reads once', () => {
  it('two people are paid one after the other in one action, each seen landed', async () => {
    /* The account on the chain: who it records as paid at this moment. */
    const paidOnTheChain = new Set<string>();
    const log: string[] = [];
    const service = serviceFrom([view({ heldByCommittee: true, started: true })], log);
    const indexer = await indexerOf(service)();
    let reads = 0;
    let sending = '';
    const reach = aCompanyOfOneSeat({
      account: ACCOUNT,
      holders: async () => ({ ...(await walletReadsTheVault.onChain(VAULT)).holders, account: ACCOUNT }),
      handOver: {
        path: 'chain',
        toChain: async () => void paidOnTheChain.add(sending)
      },
      judges: judgesServing({
        directoryHereFor: () => async () => aDirectoryWith('acc_1', []),
        filingJudgeFor: () => async () => () => null
      }),
      chain: aChainServing({
        indexer,
        payments: async () => {
          reads += 1;
          const then = new Set(paidOnTheChain);
          return (entries) => ({
            held: entries.filter((e) => then.has(e)),
            heldBefore: [],
            payKeyCommitments: [],
            payKeyLinks: [],
            payKeyWraps: [],
            openRounds: [],
            entries: then.size
          });
        }
      }),
      builder: {
        ...builder(log),
        chainAtOneBlock: async () => ({
          ...(await behindAt(indexer).payoutState(VAULT)),
          accountState: [...paidOnTheChain].join()
        }),
        lineAtABlock: async ({ accountState, leaf }) => ({ paid: accountState.split(',').includes(leaf), notes: [] })
      }
    });
    const ctx = aStepContext({
      intent: intent('pay-run', { provedOn: 'device' }),
      steps: 3,
      keys: pinnedIn({ accounts: {} }, reach.label, ACCOUNT),
      confirm: async () => undefined,
      tell: () => undefined
    });
    let waits = 0;
    const doors = {
      ...payDoorsFor(
        ctx,
        reach,
        aOneOffPaymentReach({
          now: () => NOW_MS,
          pause: async () => {
            waits += 1;
          }
        })
      ),
      waitMs: 60,
      everyMs: 5
    };
    /* An action reads the record before it pays: whom to pay at all. */
    expect((await reach.paymentRecord())(LEAVES).held).toEqual([]);
    for (const leaf of LEAVES) {
      sending = leaf;
      /* RED WHEN: a payment is looked for in the record read before it was made, so it is never seen to land. */
      await expect(payPubliclyFromCompanyVault(doors, paying(leaf)), leaf).resolves.toBeUndefined();
    }
    expect([...paidOnTheChain]).toEqual([...LEAVES]);
    /*
     * RED WHEN: the stand-in record already names a payment made in this action, so this test no longer shows that the
     * wallet reads it only once.
     */
    expect([reads, (await reach.paymentRecord())(LEAVES).held]).toEqual([1, []]);
    expect(waits).toBe(0);
  });
});
