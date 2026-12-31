// @vitest-environment node
/** A payment made in the worker, from the screen's side: its yes, its record, and what is told when either side ends. */
import { InMemoryTransactionHistoryStorage, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { openTheStore, walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import type { Proved } from '../session/proved.js';
import { provedFor } from '../testing/a-passkey-that-answers.js';
import { aWalletHere, type WalletHere } from './a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from './a-worker-in-this-process.test-support.js';
import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import { readSends, sendRecordsFor } from './pending.js';
import { unshieldedAddressFor } from './public-address.js';
import { stopEveryWallet } from './running-wallet.js';
import { parseRecipient, recipientBech32, type SendState } from './send.js';
import { startSend } from './send-from-the-screen.js';
import type { PendingSend, SendRecords } from './send-record.js';
import { refusedBesideItsLike, stoppedUnseen } from './sends-being-made.js';
import type { PartRead } from './wallet-asks.js';
import { type WalletWorker, walletWorker } from './wallet-worker-client.js';

let here: WalletHere;
let workers: WorkerHere[];
let handedOver: unknown[];
/** The passkey, asked for the one payment of each test. */
let yes: Proved<'send'>;
/** Whether the wallet a passkey was asked in is open still. */
let stillOpen: boolean;
/** What the network answers a payment handed to it. */
let network: () => Promise<never>;
const neverAnswers = (): Promise<never> => new Promise(() => undefined);

beforeEach(async () => {
  here = aWalletHere();
  const store = openTheStore(() => here.browser.factory);
  await store.ready();
  await store.landWallet({ root: here.secret, arrived: 'made', passkeys: [testPasskey('cred-0')], seen: [] });
  yes = await provedFor(here.open.walletId, 'send');
  workers = [];
  handedOver = [];
  network = neverAnswers;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  /* The wallet on the stand-in holds no DUST, so its payments carry no fee and are not checked for one. */
  const choose = Reflect.get(WalletFacade.prototype, 'transferTransaction');
  vi.spyOn(WalletFacade.prototype, 'transferTransaction').mockImplementation(function (
    this: WalletFacade,
    outputs,
    options
  ) {
    return Reflect.apply(choose, this, [outputs, { ...options, payFees: false }]);
  });
  vi.spyOn(WalletFacade.prototype, 'validateTransaction').mockImplementation(async () => Reflect.get({}, 'nothing'));
});
afterEach(async () => {
  for (const worker of workers) worker.terminate();
  await stopEveryWallet();
  here.browser.close();
  vi.restoreAllMocks();
});

const theWorker = (): WalletWorker =>
  walletWorker(
    here.open,
    () => {
      const services = {
        submissionService: () => ({
          submitTransaction: (tx: unknown) => {
            handedOver.push(tx);
            return network();
          },
          close: async () => undefined
        })
      };
      const worker = aWorkerHere(here, { services });
      workers.push(worker);
      return worker;
    },
    { startsWithinMs: 5_000, stopsWithinMs: 2_000 }
  );

const stranger = () => unshieldedAddressFor(identityFromSecret(newSecret()), 0);
const plan = (stars = 1_000n, to = stranger()) => ({ recipient: parseRecipient(to, NETWORK), stars });

/** The records this wallet keeps in the browser, each step of theirs told as it is taken. */
const recordsHere = (step: (name: string) => void = () => undefined): SendRecords => {
  const records = sendRecordsFor(here.secret, 0);
  return {
    ...records,
    atThePress: async (payment) => {
      step('at-the-press');
      return records.atThePress(payment);
    },
    write: async (draft, before) => {
      step('before the record');
      await records.write(draft, before);
      step('the record written');
    },
    /* A disk that is slow, so that the worker has long stopped when the record is taken back. */
    takeBack: async (key) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await records.takeBack(key);
    }
  };
};

/** What stands on record, read as the next unlock reads it. */
const recorded = async (): Promise<readonly PendingSend[]> => {
  await walletStore().openRoot(here.open.walletId);
  return (await readSends(here.secret)).records;
};

/** Locks the wallet as the open window does. */
const locked = async (worker: WalletWorker): Promise<void> => {
  const close = walletStore().closerOf(here.open.walletId);
  await worker.stop();
  close();
};

interface Sending {
  readonly states: SendState[];
  readonly sending: ReturnType<typeof startSend>;
  /** Resolves with the state of this name. */
  readonly once: (name: SendState['name'], stage?: string) => Promise<SendState>;
}

const aSending = (
  worker: WalletWorker,
  pending: SendRecords,
  { of = plan(), heard = () => undefined }: { of?: ReturnType<typeof plan>; heard?: (state: SendState) => void } = {}
): Sending => {
  const states: SendState[] = [];
  const sending = startSend(
    { account: 0, walletId: here.open.walletId, worker: () => worker, pending },
    of,
    (state) => {
      states.push(state);
      heard(state);
    }
  );
  const once: Sending['once'] = (name, stage) =>
    vi.waitFor(() => {
      const state = states.find(
        (one) => one.name === name && (stage === undefined || ('stage' in one && one.stage === stage))
      );
      if (state === undefined) throw new Error(`no ${name} in ${JSON.stringify(states.map((one) => one.name))}`);
      return state;
    }, 5_000);
  return { states, sending, once };
};

/** Asks for the public balance, and answers it once it is read. */
const publicBalance = (worker: WalletWorker) => {
  const read: PartRead[] = [];
  const asked = worker.ask('balances', { account: 0, part: 'unshielded' }, { news: (one) => read.push(one) });
  const once = vi.waitFor(() => {
    const whole = read.find((one) => one.complete);
    if (whole === undefined) throw new Error('not read yet');
    return whole.balances[NIGHT_UNSHIELDED_RAW];
  }, 5_000);
  return { asked, once };
};

/** What the wallet can spend in public, read by a worker of its own after everything else has stopped. */
const canSpend = async (): Promise<bigint | undefined> => {
  const worker = theWorker();
  const { asked, once } = publicBalance(worker);
  const spendable = await once;
  asked.letGo();
  await asked.answer;
  await worker.stop();
  return spendable;
};

describe('a payment the person confirms', () => {
  it('is written down before it is handed over, once, and its answer is kept on the record', async () => {
    const steps: string[] = [];
    const kept = recordsHere((name) => steps.push(`${name}, ${handedOver.length} handed over`));
    const { sending, once } = aSending(theWorker(), kept);
    const confirm = await once('confirm');
    expect(confirm).toMatchObject({ facts: { stars: 1_000n, nightBefore: 12_000n, readBack: 'transaction' } });
    expect(await recorded()).toEqual([]);
    sending.confirm(yes);
    sending.confirm(yes);
    await vi.waitFor(() => expect(handedOver).toHaveLength(1), 5_000);
    /* RED WHEN: a payment leaves with no record of it, or before the screen's side said yes. */
    expect(steps).toEqual([
      'at-the-press, 0 handed over',
      'before the record, 0 handed over',
      'the record written, 0 handed over'
    ]);
    expect(await recorded()).toHaveLength(1);
  });

  it('that leaves while the wallet cannot be saved says so on its record', async () => {
    const { sending, once } = aSending(theWorker(), recordsHere());
    await once('confirm');
    vi.spyOn(InMemoryTransactionHistoryStorage.prototype, 'serialize').mockRejectedValue(new Error('no room'));
    sending.confirm(yes);
    await vi.waitFor(() => expect(handedOver).toHaveLength(1), 5_000);
    /* RED WHEN: nothing says that the next opening will count this payment's coins as free. */
    await vi.waitFor(async () => expect(await recorded()).toEqual([expect.objectContaining({ unsaved: true })]));
  });

  it('that stopped after a double press may be made again', async () => {
    const full = { ...recordsHere(), write: () => Promise.reject(new Error('the disk is full')) };
    const same = plan();
    const { sending, once } = aSending(theWorker(), full, { of: same });
    await once('confirm');
    sending.confirm(yes);
    sending.confirm(yes);
    await once('refused');
    const again = { recipientBech32: recipientBech32(same.recipient), stars: same.stars };
    /* RED WHEN: a second press leaves a note nothing ends, and the payment is refused until the page is loaded again. */
    expect(() => refusedBesideItsLike(here.open.walletId, again)).not.toThrow();
  });

  it('is not made at all where its record cannot be written, in the words of that refusal', async () => {
    const kept = recordsHere();
    const full = { ...kept, write: () => Promise.reject(new Error('the disk is full')) };
    const { sending, once } = aSending(theWorker(), full);
    await once('confirm');
    sending.confirm(yes);
    /* RED WHEN: a payment no record could be kept of leaves all the same. */
    expect(await once('refused')).toMatchObject({ code: 'not-saved', details: 'the disk is full' });
    expect(handedOver).toEqual([]);
  });

  it('is refused beside its like, and may be made once the first has given up', async () => {
    const worker = theWorker();
    const kept = recordsHere();
    const same = plan();
    const prove = vi.spyOn(WalletFacade.prototype, 'finalizeRecipe');
    let failProof = (_: Error): void => undefined;
    prove.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          failProof = reject;
        })
    );
    const first = aSending(worker, kept, { of: same });
    await first.once('confirm');
    first.sending.confirm(yes);
    await first.once('working', 'proving');
    first.sending.detach();
    const second = aSending(worker, kept, { of: same });
    /* RED WHEN: a payment whose proof is being made, which no record shows yet, is made a second time. */
    expect(await second.once('refused')).toMatchObject({ code: 'on-its-way' });
    failProof(new Error('the proof failed'));
    /* RED WHEN: a person who left the screen is never told that their payment stopped. */
    await vi.waitFor(() => expect(stoppedUnseen(here.open.walletId)).toHaveLength(1));
    expect(stoppedUnseen(here.open.walletId)[0]).toMatchObject({
      payment: { stars: 1_000n },
      why: { code: 'went-wrong' }
    });
    expect(() => refusedBesideItsLike(here.open.walletId, { recipientBech32: 'other', stars: 1n })).not.toThrow();
    const third = aSending(worker, kept, { of: same });
    await third.once('confirm');
    third.sending.cancel();
    await third.once('cancelled');
  });
});

describe('a passkey', () => {
  it.each([
    ['asked for something else', () => provedFor(here.open.walletId, 'make-pieces')],
    ['of a wallet closed since', () => provedFor(here.open.walletId, 'send', () => stillOpen)],
    [
      'used already',
      async () => {
        const spent = await provedFor(here.open.walletId, 'send');
        spent.use('send', here.open.walletId);
        return spent;
      }
    ]
  ])('%s sends nothing, and the payment may still be confirmed or left', async (_, asked) => {
    stillOpen = true;
    const wrong = await asked();
    stillOpen = false;
    const { sending, once } = aSending(theWorker(), recordsHere());
    await once('confirm');
    // @ts-expect-error -- a screen that forgets the passkey does not compile
    expect(() => sending.confirm()).toThrow();
    // @ts-expect-error -- nor does one that hands on a passkey asked for something else
    expect(() => sending.confirm(wrong)).toThrow(/nothing was done/u);
    /* RED WHEN: a payment leaves with no passkey asked for it. */
    expect(handedOver).toEqual([]);
    sending.confirm(yes);
    await vi.waitFor(() => expect(handedOver).toHaveLength(1), 5_000);
  });
});

describe('a screen that is left', () => {
  it('at its confirm card by a lock has its coins given back, and nothing is sent', async () => {
    const worker = theWorker();
    const { sending, once } = aSending(worker, recordsHere());
    await once('confirm');
    /* The wallet's worker is told to stop before the screen that is put away with it says anything. */
    const stopping = locked(worker);
    sending.detach();
    await Promise.all([stopping, sending.ended]);
    /* RED WHEN: the coins of a payment nobody confirmed stay set aside after the wallet locked itself. */
    expect(handedOver).toEqual([]);
    expect(await recorded()).toEqual([]);
    expect(await canSpend()).toBe(12_000n);
  });

  it('before Confirm gives the coins back and lets go of the wallet', async () => {
    const worker = theWorker();
    const kept = recordsHere();
    const { sending, once } = aSending(worker, kept);
    await once('confirm');
    sending.detach();
    sending.confirm(yes);
    /* RED WHEN: the wallet of a payment nobody will confirm runs on, so it is never saved. */
    await vi.waitFor(async () => expect(await here.row()).toBeDefined(), 5_000);
    await worker.stop();
    expect(handedOver).toEqual([]);
    expect(await recorded()).toEqual([]);
    expect(await canSpend()).toBe(12_000n);
  });

  it('after Confirm changes nothing: the payment leaves, and its answer is still kept', async () => {
    network = () => Promise.reject(Object.assign(new Error('gone'), {}));
    const kept = recordsHere();
    const { sending, states, once } = aSending(theWorker(), kept);
    await once('confirm');
    sending.confirm(yes);
    sending.detach();
    const told = states.length;
    /* RED WHEN: leaving the screen stops a payment the person confirmed. */
    await vi.waitFor(() => expect(handedOver).toHaveLength(1), 5_000);
    expect(await recorded()).toHaveLength(1);
    expect(states).toHaveLength(told);
  });
});

describe('a wallet locked in the middle of a payment', () => {
  /** Each step the payment passes, and whether it may have left when the lock falls there. */
  const STEPS = [
    ['at the press', 'at-the-press', false],
    ['as the wallet is read', 'working starting', false],
    ['as the person is asked', 'confirm', false],
    ['as it is signed', 'working signing', false],
    ['as it is proved', 'working proving', false],
    ['before its record is written', 'before the record', false],
    ['as its record has been written', 'the record written', false],
    ['once it was handed over', 'handed over', true]
  ] as const;

  it.each(STEPS)('%s', async (_, at, left) => {
    const worker = theWorker();
    const stopping: Promise<void>[] = [];
    const step = (name: string): void => {
      if (name === at && stopping.length === 0) stopping.push(locked(worker));
    };
    network = () => {
      step('handed over');
      return neverAnswers();
    };
    const kept = recordsHere(step);
    const { sending, once } = aSending(worker, kept, {
      heard: (state) => {
        step(state.name === 'working' ? `working ${state.stage}` : state.name);
        if (state.name === 'confirm') sending.confirm(yes);
      }
    });
    await vi.waitFor(() => expect(stopping).toHaveLength(1), 10_000);
    await Promise.all(stopping);
    /* RED WHEN: a yes is given after the lock, or a payment that never left is told, or kept, as if it had. */
    expect(handedOver).toHaveLength(left ? 1 : 0);
    await once(left ? 'unknown' : 'refused');
    expect(await recorded()).toHaveLength(left ? 1 : 0);
    if (!left) expect(await canSpend()).toBe(12_000n);
  });

  it.each([
    ['before the yes', 'working proving', 'refused'],
    ['after it', 'handed over', 'unknown']
  ] as const)('a worker that dies %s', async (_, at, told) => {
    const step = (name: string): void => {
      if (name === at) workers[0]?.fail('out of memory');
    };
    network = () => {
      step('handed over');
      return neverAnswers();
    };
    const kept = recordsHere();
    const { sending, once } = aSending(theWorker(), kept, {
      heard: (state) => {
        if (state.name === 'working') step(`working ${state.stage}`);
        if (state.name === 'confirm') sending.confirm(yes);
      }
    });
    /* RED WHEN: a payment that may have left is told as not sent, or one that did not as if it had. */
    expect(await once(told)).toMatchObject({
      message:
        told === 'refused'
          ? expect.stringContaining('Nothing was sent and no money moved.')
          : expect.stringContaining('Do not send it again.')
    });
    expect(await recorded()).toHaveLength(told === 'refused' ? 0 : 1);
  });
});

it('a worker that dies as the record is written, before the yes, has sent nothing, and the record is taken back', async () => {
  const kept = recordsHere();
  const dying: SendRecords = {
    ...kept,
    write: async (draft, before) => {
      await kept.write(draft, before);
      queueMicrotask(() => workers[0]?.fail('out of memory'));
    }
  };
  const { sending, once } = aSending(theWorker(), dying);
  await once('confirm');
  sending.confirm(yes);
  /* RED WHEN: a payment that got no yes is told as one that may have left, or its record goes on refusing the next. */
  expect(await once('refused')).toMatchObject({ message: expect.stringContaining('Nothing was sent') });
  await vi.waitFor(async () => expect(await recorded()).toEqual([]), 5_000);
  expect(handedOver).toEqual([]);
});

it('a wallet forgotten in another tab as the yes is given sends nothing', async () => {
  const tab = here.browser.tab();
  const kept = recordsHere();
  const written = vi.fn();
  const forgetting: SendRecords = {
    ...kept,
    write: async (draft, before) => {
      await kept.write(draft, before);
      written((await recorded()).length);
      await tab.forgetWallet(here.open.walletId);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  };
  const { sending, once } = aSending(theWorker(), forgetting);
  await once('confirm');
  sending.confirm(yes);
  /* RED WHEN: a yes sends from a wallet that is ending. */
  expect(await once('refused')).toMatchObject({ code: 'not-saved' });
  expect(written).toHaveBeenCalledWith(1);
  expect(handedOver).toEqual([]);
});

it('a balance and a payment on one page run one wallet', async () => {
  const worker = theWorker();
  const { asked, once: balanceRead } = publicBalance(worker);
  await balanceRead;
  const started = vi.spyOn(WalletFacade, 'init');
  const kept = recordsHere();
  const { sending, once } = aSending(worker, kept);
  await once('confirm');
  /* RED WHEN: a payment opens a wallet of its own beside the balance's, and reads the chain again. */
  expect(started).not.toHaveBeenCalled();
  sending.cancel();
  await once('cancelled');
  asked.letGo();
});

it('a rehearsal runs in the worker on a chain of its own, and touches neither the records nor the wallet', async () => {
  vi.mocked(WalletFacade.prototype.transferTransaction).mockRestore();
  vi.mocked(WalletFacade.prototype.validateTransaction).mockRestore();
  const worker = theWorker();
  const pretend = { name: 'one', scenario: 'ordinary' } as const;
  const states: SendState[] = [];
  const sending = startSend(
    { account: 0, walletId: here.open.walletId, worker: () => worker, pretend },
    plan(),
    (state) => {
      states.push(state);
      if (state.name === 'confirm') sending.confirm(yes);
    }
  );
  await vi.waitFor(() => expect(states.at(-1)?.name).toBe('sent'), 20_000);
  worker.endPretend('one');
  await worker.stop();
  /* RED WHEN: a pretend payment reaches the network, or the wallet's own saved state. */
  expect(handedOver).toEqual([]);
  expect(await here.saved()).toBeUndefined();
}, 30_000);
