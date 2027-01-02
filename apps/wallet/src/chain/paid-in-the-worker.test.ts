// @vitest-environment node
/** A deposit and a fee paid in the worker, as the actions ask for them: who holds the coins, and what is told of an end. */
import { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { finishedFrom, withItsFeeAdded } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aWalletHere, chosenPayment, onceRead, type WalletHere } from './a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from './a-worker-in-this-process.test-support.js';
import { BalanceRefused } from './balance-refused.js';
import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import { leftBy } from './coins-in-hand.js';
import type * as DepositPaid from './deposit-paid-here.js';
import type * as DepositRead from './deposit-read.js';
import { FeeRefused, OwnFeeNotPaid } from './fee-refused.js';
import type { FeeAsks } from './own-wallet.js';
import { depositPayer, ownWalletHere } from './own-wallet-here.js';
import type * as OwnDust from './paid-from-own-dust.js';
import { stopEveryWallet } from './running-wallet.js';
import { type FeeAndSubmit, straightFromTheOwnWallet } from './sent-straight-to-the-chain.js';
import type { PartRead } from './wallet-asks.js';
import { type WalletWorker, walletWorker } from './wallet-worker-client.js';

/** Whether the services a wallet is opened over can be reached. */
let opens: boolean;

/*
 * The stand-in wallet holds no DUST and no proven call, which a fee and a deposit need. So both are stood in for here
 * by a choice of public coins, made by the running wallet and given back or used in the same way.
 */
const chosen = async (o: { inHand?: DepositPaid.BalanceDoors['inHand']; facade: () => Promise<unknown> }) => {
  const facade = await o.facade();
  if (!(facade instanceof WalletFacade) || o.inHand === undefined) throw new Error('no running wallet pays');
  await onceRead({ facade });
  return o.inHand(
    () => chosenPayment({ facade }, 1_000n),
    (recipe) => facade.revert(recipe)
  );
};
vi.mock('./deposit-read.js', async (real) => ({
  ...(await real<typeof DepositRead>()),
  readTheDeposit: () => ({ tx: {}, takes: { kind: 'public', token: '', amount: 1_000n } })
}));
vi.mock('./deposit-paid-here.js', async (real) => ({
  ...(await real<typeof DepositPaid>()),
  payForTheDeposit: async (doors: DepositPaid.BalanceDoors) => {
    return { coins: await chosen(doors), finished: 'AQID' };
  }
}));
vi.mock('./paid-from-own-dust.js', async (real) => ({
  ...(await real<typeof OwnDust>()),
  paidFromOwnDust: async (o: OwnDust.OwnFeeDoors, finished: string, way: OwnDust.OwnFeeWay<unknown>) => {
    if (!opens) return (await real<typeof OwnDust>()).paidFromOwnDust(o, finished, way);
    const coins = await chosen(o);
    const stopped = async () => {
      await coins.giveBack();
      throw new OwnFeeNotPaid('not-paid', 'stopped');
    };
    if ((await way.confirm?.(7n)) === false) return stopped();
    await leftBy(coins, way).catch(stopped);
    return Reflect.apply(way.send, way, [await o.facade(), { serialize: () => new Uint8Array([1, 2, 3]) }]);
  }
}));

let here: WalletHere;
let workers: WorkerHere[];
let worker: WalletWorker;
let network: () => Promise<string>;
let handedOver: number;
vi.mock('./the-wallets-worker.js', () => ({ theWalletsWorker: () => worker }));
vi.mock('./the-live-chain.js', async (real) => ({ ...(await real<object>()), liveChain: undefined }));

const ours = identityFromSecret(newSecret());
const DEPOSIT = { transaction: 'AAAA', vault: 'ab'.repeat(32), company: 'cd'.repeat(32) };
const MINE = { identifiers: ['aa'], parts: [1] };

const aWorker = (): WalletWorker =>
  walletWorker(
    here.open,
    () => {
      const submitTransaction = () => new Promise<never>(() => undefined);
      const one = aWorkerHere(here, {
        services: {
          submissionService: () => {
            if (!opens) throw new TypeError('fetch failed');
            return { submitTransaction, close: async () => undefined };
          }
        }
      });
      workers.push(one);
      return one;
    },
    { startsWithinMs: 5_000, stopsWithinMs: 2_000 }
  );

beforeEach(() => {
  here = aWalletHere();
  workers = [];
  handedOver = 0;
  opens = true;
  network = async () => 'taken';
  worker = aWorker();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(WalletFacade.prototype, 'submitTransaction').mockImplementation(async () => {
    handedOver += 1;
    return network();
  });
});
afterEach(async () => {
  for (const one of workers) one.terminate();
  await stopEveryWallet();
  here.browser.close();
  vi.restoreAllMocks();
});

/** What the wallet can spend in public, read by a worker of its own once this one has stopped. */
const canSpend = async (): Promise<bigint | undefined> => {
  await worker.stop();
  const next = aWorker();
  const read: PartRead[] = [];
  const asked = next.ask('balances', { account: 0, part: 'unshielded' }, { news: (one) => read.push(one) });
  await vi.waitFor(() => expect(read.some(({ complete }) => complete)).toBe(true), 5_000);
  asked.letGo();
  await asked.answer;
  await next.stop();
  return read.find(({ complete }) => complete)?.balances[NIGHT_UNSHIELDED_RAW];
};
const wanted = () => true;

describe('a deposit paid in the worker', () => {
  it('is handed over finished; its coins come back when nobody was handed it', async () => {
    const paid = await depositPayer(ours, 0).pay(DEPOSIT, wanted);
    expect(paid.finished).toBe('AQID');
    paid.end(false);
    /* RED WHEN: a deposit that never left keeps the person's money set aside. */
    await vi.waitFor(async () => expect(await here.row()).toBeDefined(), 5_000);
    expect(await canSpend()).toBe(12_000n);
  });

  it('with the fee payer keeps its coins held, through a lock too', async () => {
    const paid = await depositPayer(ours, 0).pay(DEPOSIT, wanted);
    expect(paid.finished).toBe('AQID');
    const revert = vi.spyOn(WalletFacade.prototype, 'revert');
    /* RED WHEN: a lock frees the coins of a deposit somebody can still send, and they are spent a second time. */
    expect(await canSpend()).toBe(7_000n);
    expect(revert).not.toHaveBeenCalled();
  });

  it('that the person stopped gives its coins back, and hands nothing over', async () => {
    await expect(depositPayer(ours, 0).pay(DEPOSIT, () => false)).rejects.toMatchObject({
      name: 'BalanceRefused',
      message: 'you stopped, so this wallet added nothing. Nothing has been paid.'
    });
    expect(await canSpend()).toBe(12_000n);
  });

  it('is told as not paid when the worker is gone before its bytes came', async () => {
    const paying = depositPayer(ours, 0).pay(DEPOSIT, () => {
      workers[0]?.fail('out of memory');
      return true;
    });
    /* RED WHEN: a worker that died leaves the action waiting, or in words no person was told before. */
    await expect(paying).rejects.toBeInstanceOf(BalanceRefused);
    await expect(paying).rejects.toThrow(/out of memory.*Nothing has been paid\.$/u);
  });
});

describe("a fee paid from the person's own DUST in the worker", () => {
  const asks = (over: Omit<Partial<FeeAsks>, 'handedOver'> = {}) => ({
    stillWanted: wanted,
    handedOver: vi.fn(),
    ...over
  });

  it('is shown, leaves once the person said yes, and answers how it ended', async () => {
    const fees: bigint[] = [];
    const way = asks({ confirm: async (fee) => (fees.push(fee), true) });
    expect(await ownWalletHere(ours, 0).fee('AAAA', MINE, way)).toEqual({ landed: true });
    expect([fees, handedOver, way.handedOver.mock.calls.length]).toEqual([[7n], 1, 1]);
  });

  it('is refused as before when the person says no, with the coins back', async () => {
    const way = asks({ confirm: async () => false });
    await expect(ownWalletHere(ours, 0).fee('AAAA', MINE, way)).rejects.toBeInstanceOf(OwnFeeNotPaid);
    expect(way.handedOver).not.toHaveBeenCalled();
    expect(await canSpend()).toBe(12_000n);
    expect(handedOver).toBe(0);
  });

  it('comes back with the very error the action threw as it was asked', async () => {
    const stopped = Object.assign(new Error('the company changed'), { thisSendNotSent: true, act: () => 1 });
    const way = asks({ confirm: () => Promise.reject(stopped) });
    /* RED WHEN: an action no longer knows its own stop, and tells the person something else. */
    await expect(ownWalletHere(ours, 0).fee('AAAA', MINE, way)).rejects.toBe(stopped);
  });

  it('is handed to the company its service, and by the wallet itself only when that is not reached', async () => {
    const submitted: string[] = [];
    const taken = asks({ submit: async (paid) => (submitted.push(paid), 'taken') });
    expect(await ownWalletHere(ours, 0).fee('AAAA', MINE, taken)).toEqual({ landed: true });
    expect([submitted, handedOver]).toEqual([['AQID'], 0]);
    const notReached = asks({ submit: async () => ({ mayBeHeld: false }) });
    expect(await ownWalletHere(ours, 0).fee('AAAA', MINE, notReached)).toEqual({ landed: true });
    expect(handedOver).toBe(1);
  });

  it.each([
    ['before the yes', false, FeeRefused],
    ['after it', true, MayStillLand]
  ] as const)('a worker that dies %s', async (_, isAfter, told) => {
    const dies = () => workers[0]?.fail('out of memory');
    network = async () => {
      dies();
      return new Promise(() => undefined);
    };
    const way = asks(isAfter ? {} : { confirm: async () => (dies(), true) });
    const paying = ownWalletHere(ours, 0).fee('AAAA', MINE, way);
    /* RED WHEN: what may have left is told as not sent, or what did not as if it might land. */
    await expect(paying).rejects.toBeInstanceOf(told);
    await expect(paying).rejects.toThrow('out of memory');
    expect(way.handedOver).toHaveBeenCalledTimes(isAfter ? 1 : 0);
  });
});

describe('a call whose fee somebody else was asked to pay', () => {
  const ACCOUNT = 'ac'.repeat(32);
  const call = callsIn([[ACCOUNT, 'approve']]);
  /* A payer adds its fee to the bytes it was given. */
  const paidByThem = (given: string) => ({
    tx: toBase64(withItsFeeAdded(finishedFrom(fromBase64(given))).serialize())
  });
  const saysNo = Object.assign(new Error('not now'), { status: 503, error: 'not now', nothingWasSent: true });
  const send = (way: FeeAndSubmit): Promise<void> => {
    const ledger = async () => ({
      Transaction: {
        deserialize: (_s: 'signature', _p: 'proof', bound: 'pre-binding' | 'binding', raw: Uint8Array) =>
          bound === 'binding' ? finishedFrom(raw) : call
      }
    });
    return straightFromTheOwnWallet(
      () => ({ ...ownWalletHere(ours, 0), ledger }),
      wanted,
      { over: false },
      way
    )(toBase64(call.serialize()), { kind: 'account-call', contract: ACCOUNT, circuit: 'approve' });
  };

  it('may still land when the worker dies as they answer', async () => {
    const sending = send({
      sponsor: async (tx) => {
        workers[0]?.fail('out of memory');
        return paidByThem(tx);
      }
    });
    /* RED WHEN: a call they can send is told as not sent, so the action lets go of its record and makes it again. */
    await expect(sending).rejects.toBeInstanceOf(MayStillLand);
    await expect(sending).rejects.toThrow('out of memory');
  });

  it("is offered to the person's own DUST when the worker dies and they say no", async () => {
    const offer = vi.fn(async () => true);
    await send({
      sponsor: async () => {
        workers[0]?.fail('out of memory');
        throw saysNo;
      },
      offer
    });
    expect([offer.mock.calls.length, handedOver]).toEqual([1, 1]);
  });

  it('may still land when this wallet cannot be opened after them', async () => {
    opens = false;
    const sending = send({ sponsor: () => Promise.reject(saysNo), offer: async () => true });
    /* RED WHEN: the person is not told that somebody else holds a copy. */
    await expect(sending).rejects.toBeInstanceOf(MayStillLand);
    await expect(sending).rejects.toThrow(/could not open its DUST.*fetch failed.*a fee payer was asked/u);
  });

  it('is refused as not sent when nobody was asked and the wallet cannot be opened', async () => {
    opens = false;
    const sending = send({ offer: async () => true });
    /* RED WHEN: a wallet that never opened leaves the person with a bare error. */
    await expect(sending).rejects.toBeInstanceOf(OwnFeeNotPaid);
    await expect(sending).rejects.toMatchObject({ nothingWasSent: true });
  });
});
