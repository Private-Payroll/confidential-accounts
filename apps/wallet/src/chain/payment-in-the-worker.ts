/** One payment made on the worker's side: the engine over the wallet that runs, asking the screen before it leaves. */
import { NETWORK } from '../config.js';
import { nameOf } from '../lib/failure-text.js';
import type { MoneyOf } from './balance.js';
import { CHAIN_STOPPED, ChainUnread } from './chain-read-wait.js';
import { type RehearsalDoors, rehearsalDoors, type RehearsalScenario } from './rehearsal.js';
import type { RunningWallet, WalletEnd } from './running-wallet.js';
import { parseRecipient, type SendDoors } from './send.js';
import { runSend } from './send-engine.js';
import type { SendRecords } from './send-record.js';
import { liveChain } from './the-live-chain.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import type { WalletAsks } from './wallet-asks.js';
import { PARTS } from './wallet-parts.js';
import type { Answering, AskTheScreen } from './wallet-worker.js';

/** The pretend chains payments are rehearsed on: one at a time, with the wallet and the records it was begun with. */
interface PretendChains {
  readonly of: (name: string, identity: MoneyOf, account: number, scenario: RehearsalScenario) => RehearsalDoors;
  /** Ends the one of this name, or whichever runs. */
  readonly end: (name?: string) => Promise<void>;
}

export function pretendChains(): PretendChains {
  let here: { readonly name: string; readonly doors: RehearsalDoors } | null = null;
  const end = async (name?: string): Promise<void> => {
    if (here === null || (name !== undefined && here.name !== name)) return;
    const { doors } = here;
    here = null;
    await doors.stop();
  };
  return {
    of: (name, identity, account, scenario) => {
      if (here?.name !== name) {
        void end();
        here = { name, doors: rehearsalDoors(identity, account, scenario) };
      }
      return here.doors;
    },
    end
  };
}

/** The payment's records, which the screen's side keeps: its yes is a record written. */
const recordsOnTheScreensSide = (ask: AskTheScreen): SendRecords => ({
  atThePress: (payment) => ask('at-the-press', payment),
  write: async (draft, before) => {
    await ask('leave', { draft, before });
  },
  takeBack: async () => {
    await ask('not-left', null);
  },
  leftUnsaved: async (key) => {
    await ask('left-unsaved', key);
  },
  settle: async (key, outcome) => {
    await ask('keep-outcome', { key, outcome });
  }
});

/** Resolves once all three parts can pay. A silent chain is waited for as long as the payment is. */
async function readUp({ untilRead }: RunningWallet, stillWanted: () => boolean): Promise<void> {
  while (stillWanted())
    try {
      await untilRead(PARTS, stillWanted);
      return;
    } catch (cause) {
      console.warn('A payment waits on for the chain.', nameOf(cause));
    }
}

/** The doors of a payment of the wallet that runs, which is reached only once the records have been asked. */
function doorsOfTheRunning(
  account: number,
  { askTheScreen, identity, wallet }: Answering<'send'>
): { readonly doors: SendDoors; readonly letGo: () => Promise<void> } {
  let held: RunningWallet | null = null;
  let isOver = false;
  const its = (): RunningWallet => {
    if (held === null) throw new Error('no wallet runs for this payment');
    return held;
  };
  const facade: SendDoors['facade'] = async () => {
    while (!isOver) {
      const running = await wallet(account);
      let end: WalletEnd | null = null;
      if (!isOver) {
        held = running;
        void running.over.then((why) => {
          end = why;
        });
        const stillWanted = (): boolean => !isOver && end === null;
        await Promise.race([readUp(running, stillWanted), running.over]);
        if (stillWanted()) return running.facade;
      }
      await running.release();
      /* A wallet that ended because it must be read again is replaced by the next one, which reads from the chain. */
      if (end === 'failed') throw new ChainUnread(CHAIN_STOPPED);
      if (end === 'stopped') break;
    }
    throw new Error('this wallet was closed');
  };
  return {
    doors: {
      facade,
      signSegment: () => unshieldedKeystoreFor(identity, account).signDataAsync,
      inHand: (choose, giveBack) => its().send(choose, giveBack),
      saveNow: () => its().saveNow(),
      refused: (refusal, dust) => its().refused(refusal, dust),
      pending: recordsOnTheScreensSide(askTheScreen),
      chain: liveChain,
      dustReadings: () => its().dustReadings()
    },
    letGo: async () => {
      isOver = true;
      await held?.release();
    }
  };
}

/** Makes one payment, telling each of its states, and answers once nothing more will be told of it. */
export async function paymentMade(
  { account, recipientBech32, stars, pretend }: WalletAsks['send']['ask'],
  by: Answering<'send'>,
  chains: PretendChains
): Promise<null> {
  const { doors, letGo } =
    pretend === undefined
      ? doorsOfTheRunning(account, by)
      : {
          doors: chains.of(pretend.name, by.identity, account, pretend.scenario),
          letGo: () => Promise.resolve()
        };
  /* Read again on this side, so that what is paid is what this side understood. */
  const recipient = parseRecipient(recipientBech32, NETWORK);
  const sending = runSend(doors, { recipient, stars }, by.tell);
  by.hear((word) => {
    if (word === 'confirm') sending.confirm();
    else if (word === 'cancel') sending.cancel();
    else sending.detach();
  });
  try {
    await sending.ended;
  } finally {
    await letGo();
  }
  return null;
}
