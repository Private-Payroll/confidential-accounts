/**
 * The one way a transaction leaves this wallet: finished here, its fee added by a fee payer or paid from the person's own
 * DUST, sent by the wallet, and its ending read from the chain.
 */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, type FinalizedTx, type SignSegment, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { redactSecrets } from 'vaults-core/core/redact-secrets.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import { callNoLongerRuns, dustWasJustUsed, poolRefusalOf } from 'vaults-core/midnight/node-refusal.js';
import { A_WALLET_WAITS_FOR_ITS_FEE_MS, withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { causesOf, submissionRejectionOf } from 'vaults-core/midnight/wallet-sdk-failure.js';
import {
  type CallKept,
  type ChainCall,
  MayStillLand,
  refusedAsOutrun,
  saysNothingWasSent,
  serviceNotReached
} from 'vaults-web-shared/hand-over.js';

import { onlyTheFeeAddedRefusal } from './a-sponsored-call-held-to-its-fee-only.js';
import { actsOnThisWalletsLedger } from './carried.js';
import type { BalanceDoors } from './deposit-paid-here.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import { FeeRefused, OwnFeeNotPaid, type OwnWalletFacade, paidFromOwnDust, said } from './paid-from-own-dust.js';
import { answerFor, type ChainReader, LOOK_EVERY_MS, ownPartOf, watchedOnTheChain } from './seen-on-the-chain.js';
import { arrivesFinished, notWhatIsSentRefusal } from './what-is-sent-straight.js';

/** The ledger as this wallet reads what it sends with it: proven, or finished. */
export interface LedgerForSending {
  readonly Transaction: {
    deserialize(s: 'signature', p: 'proof', b: 'pre-binding' | 'binding', raw: Uint8Array): SubmittedTransaction;
  };
}

/** A connection to the node: it takes a finished transaction, as base64, and is closed after the send. */
export interface NodeForSending {
  readonly send: (paid: string) => Promise<unknown>;
  readonly close: () => Promise<void>;
}

/** What sending asks of the person's own wallet. */
export interface OwnWalletDoors {
  readonly ledger: () => Promise<LedgerForSending>;
  readonly facade: () => Promise<OwnWalletFacade>;
  readonly signSegment: () => SignSegment;
  readonly stop?: () => Promise<void>;
  /** The node alone, for a call finished and paid for elsewhere: no wallet is opened and nothing of the chain is read. */
  readonly node?: () => Promise<NodeForSending>;
  /** The chain read beside a send, from the wallet's own indexer. Absent, only the submission itself says how it ended. */
  readonly chain?: ChainReader;
  /** How often the chain is read beside a send, and how long a send with no answer is waited for. */
  readonly pace?: { readonly lookEveryMs: number; readonly noAnswerAfterMs: number };
}

/** Finished bytes as the node's client takes them, read with this wallet's ledger. */
const readAsFinished = (bytes: Uint8Array): FinalizedTx =>
  WalletTransaction.adopt(
    'Finalized',
    Transaction.deserialize('signature', 'proof', 'binding', bytes),
    DefaultForkSchedule.v9
  );

/** The paying account's wallet with its DUST part started too, since a fee is paid in DUST. */
export const ownWalletFrom = (doors: BalanceDoors): OwnWalletDoors => ({
  ledger: doors.ledger,
  signSegment: doors.signSegment,
  ...(doors.stop === undefined ? {} : { stop: doors.stop }),
  node: async () => {
    const [{ makeDefaultSubmissionService }, { NODE_RPC_URL }] = await Promise.all([
      import('@midnightntwrk/wallet-sdk/capabilities/submission'),
      import('./facade.js')
    ]);
    const service = makeDefaultSubmissionService<FinalizedTx>({ relayURL: new URL(NODE_RPC_URL) });
    return {
      send: async (paid) => service.submitTransaction(readAsFinished(fromBase64(paid)), 'Finalized'),
      close: () => service.close()
    };
  },
  facade: async () => {
    const f = await doors.facade();
    await f.dust.start(doors.dustKeys());
    return f;
  }
});

/** How a fee is paid and where the paid transaction goes, beside the person's own wallet. */
export interface FeeAndSubmit {
  /** The fee payer: handed the finished transaction, as base64, and hands it back with only its fee added. */
  readonly sponsor?: (tx: string, expected: ChainCall) => Promise<{ readonly tx: string }>;
  /** How long the fee payer is waited for; past it the person's own DUST is offered. */
  readonly payerAnswersWithinMs?: number;
  /** Whoever submits the paid transaction, as base64; absent, the person's own wallet hands it to the network. */
  readonly submit?: (finished: string) => Promise<void>;
  /** Told when the person's own DUST paid instead of the fee payer. */
  readonly ownDustPaid?: () => void;
  /** Told when whoever submits could not be reached and the wallet handed the transaction to the network itself. */
  readonly unreached?: () => void;
  /** Reads the company again just before a fee payer, or a person who chose their own wallet, is asked, and throws when a
   * signer joined or left: the call's proof is made for the signers as they were, so the chain would refuse it. */
  readonly ready?: () => Promise<void>;
  /** Told once, just before the transaction first leaves this wallet: asking a fee payer counts. */
  readonly handedOver?: () => void;
  /** The person chose to pay from their own wallet: no fee payer is asked, and the choice is their yes. */
  readonly ownWalletChosen?: boolean;
  /** Asks the person whether their own DUST pays the fee, given what refused before it, or null. Absent, nothing is paid from it. */
  readonly offer?: (fee: bigint, refusedBefore: string | null) => Promise<boolean>;
  /** Whether an earlier transaction of the same action went through, so its fee is paid whatever becomes of this one. */
  readonly wentBefore?: () => boolean;
  /** For a call whose finished bytes its step keeps: whether they were handed over before, and where the end of a fee is kept. */
  readonly kept?: CallKept;
}

/** What one send tells its step: whether it was handed over, and whether the wallet had too little DUST to pay for it. */
export interface Handed {
  over: boolean;
  noDust?: boolean;
}

/** A send with no answer is waited for this long before the person is told it may still land. */
const PACE = { lookEveryMs: LOOK_EVERY_MS, noAnswerAfterMs: 10 * 60_000 };

/** Why a send ended: the last cause beneath what was thrown, since the library's own words name none, with no address in it. */
const whySending = (e: unknown): string =>
  redactSecrets(
    said(causesOf(submissionRejectionOf(e)).at(-1) ?? e).replace(/\b(?:wss?|https?):\/\/\S+/gu, 'the node')
  );

/** How long the chain is still watched once sending has ended in an error that does not say whether it was sent. */
const WATCHED_AFTER_AN_ERROR_MS = 90_000;

/** One finished transaction on its way: its bytes, what the chain knows it by, and which parts of it are its own. */
interface OnItsWay {
  readonly bytes: string;
  readonly tx: SubmittedTransaction;
  readonly identifiers: readonly string[];
  readonly parts: readonly number[];
}

/** The numbers of the parts a transaction carries before anybody adds to it. */
export const ownPartsOf = (tx: Pick<SubmittedTransaction, 'intents' | 'fallibleOffer'>): readonly number[] => [
  ...(tx.intents?.keys() ?? []),
  ...(tx.fallibleOffer?.keys() ?? [])
];

/** What the chain is asked about a transaction by. */
type AskedAbout = Pick<OnItsWay, 'identifiers' | 'parts'>;

const nothing = (what: string): FeeRefused =>
  new FeeRefused(`${what}, so this wallet paid nothing and sent nothing`, what);

/** The transaction read, held to what this step sends, and bound, so nobody it is handed to can change it or its deadline. */
async function finishedHere(
  o: Pick<OwnWalletDoors, 'ledger'>,
  tx: string,
  expected: ChainCall
): Promise<{ readonly ledger: LedgerForSending; readonly mine: OnItsWay }> {
  const ledger = await o.ledger().catch((e: unknown) => {
    throw nothing(`this wallet could not load the ledger to read the call (${said(e)})`);
  });
  let built: SubmittedTransaction;
  try {
    const binding = arrivesFinished(expected) ? 'binding' : 'pre-binding';
    built = ledger.Transaction.deserialize('signature', 'proof', binding, fromBase64(tx));
  } catch {
    throw nothing('this wallet could not read the call it built');
  }
  const notOne = notWhatIsSentRefusal(built, expected);
  if (notOne !== null) throw nothing(`the call is not the one this step sends: ${notOne}`);
  const bound = arrivesFinished(expected) ? built : built.bind();
  return {
    ledger,
    mine: {
      bytes: toBase64(bound.serialize()),
      tx: bound,
      identifiers: bound.identifiers(),
      parts: ownPartsOf(bound)
    }
  };
}

/** The chain took the transaction and its own part failed there: it is over, and its fee may have been spent. */
const failedOnTheChain = (): Error =>
  new Error('the chain took this call and refused what it does. Its network fee may have been spent.');

/** Whether the chain shows the transaction's own part landed; false while it shows nothing. Throws when that part failed. */
async function seenLanded(o: Pick<OwnWalletDoors, 'chain'>, mine: AskedAbout): Promise<boolean> {
  if (o.chain === undefined) return false;
  const part = ownPartOf(await answerFor(mine.identifiers, o.chain.status), mine.parts);
  if (part === 'failed') throw failedOnTheChain();
  return part === 'landed';
}

/** How one submission ended: on the chain, or refused by the network with its words. */
type Ended = { readonly landed: true } | { readonly refusal: NonNullable<ReturnType<typeof poolRefusalOf>> };

/** How long the indexer is waited for to show a transaction the node says is final. */
const SHOWN_ONCE_FINAL_MS = 30_000;

/** What the chain shows of the call within the time the indexer needs, or null while it shows nothing. */
const shownWithin = (shown: Promise<'landed' | 'failed'>, waitMs: number): Promise<'landed' | 'failed' | null> =>
  withinItsTime(shown, Math.min(SHOWN_ONCE_FINAL_MS, waitMs), () => null);

/** Final says the chain took the fee, not that the call's own part held: the indexer says that, a moment later. */
const finalisedAndSeen = async (shown: Promise<'landed' | 'failed'>, waitMs: number): Promise<Ended> => {
  if ((await shownWithin(shown, waitMs)) === 'failed') throw failedOnTheChain();
  return { landed: true };
};

/**
 * A refusal, once the chain had time to show the call. The node lets go of one copy of a call while another, carrying the
 * same call with another fee, is on its way into a block; a call it never took in is refused at once.
 */
const refusedUnlessSeen = async (
  refusal: NonNullable<ReturnType<typeof poolRefusalOf>>,
  shown: Promise<'landed' | 'failed'>,
  waitMs: number
): Promise<Ended> => {
  if (refusal.when === 'at-the-door') return { refusal };
  const seen = await shownWithin(shown, waitMs);
  if (seen === 'failed') throw failedOnTheChain();
  return seen === 'landed' ? { landed: true } : { refusal };
};

/**
 * One submission, with the chain read beside it: the wallet SDK waits for finality with no limit, and a dropped
 * connection answers nothing. After any failure the chain is read first, since a node refuses a call that already landed.
 */
export async function submittedAndSeen(
  o: Pick<OwnWalletDoors, 'chain' | 'pace'>,
  mine: AskedAbout,
  submit: () => Promise<unknown>
): Promise<Ended> {
  const { lookEveryMs, noAnswerAfterMs } = o.pace ?? PACE;
  const submitted = submit().then(
    () => ({ ok: true }) as const,
    (error: unknown) => ({ ok: false, error }) as const
  );
  const watch = watchedOnTheChain(
    () =>
      seenLanded(o, mine).then(
        (landed) => (landed ? ('landed' as const) : null),
        () => 'failed' as const
      ),
    lookEveryMs
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (late: 'late') => void = () => undefined;
  const late = new Promise<'late'>((resolve) => {
    stopWatching = resolve;
    timer = setTimeout(() => resolve('late'), noAnswerAfterMs);
  });
  try {
    const first = await Promise.race([submitted, watch.answered, late]);
    if (typeof first === 'object') {
      if (await seenLanded(o, mine)) return { landed: true };
      if (first.ok)
        return o.chain === undefined ? { landed: true } : await finalisedAndSeen(watch.answered, noAnswerAfterMs);
      if (first.error instanceof MayStillLand) throw first.error;
      const refusal = poolRefusalOf(first.error);
      if (refusal !== null) return await refusedUnlessSeen(refusal, watch.answered, noAnswerAfterMs);
      if (o.chain === undefined) throw new MayStillLand(said(first.error), { cause: first.error });
    }
    const why = typeof first === 'object' && !first.ok ? whySending(first.error) : null;
    if (why !== null) {
      console.warn(`sending a call ended in an error, so the chain is watched a little longer: ${why}`);
      clearTimeout(timer);
      timer = setTimeout(() => stopWatching('late'), Math.min(WATCHED_AFTER_AN_ERROR_MS, noAnswerAfterMs));
    }
    const then = typeof first === 'object' ? await Promise.race([watch.answered, late]) : first;
    if (then === 'failed') throw failedOnTheChain();
    if (then === 'landed') return { landed: true };
    throw new MayStillLand(
      why === null
        ? 'the network has not said whether it took this call'
        : `the network does not show this call, and sending it ended in an error (${why})`
    );
  } finally {
    clearTimeout(timer);
    watch.stop();
  }
}

/** Whether a failure left this device: a company that changed while the call was made ready stops it before it goes. */
const neverLeft = (e: unknown): boolean => fieldOf(e, 'thisSendNotSent') === true;

/** One send as it runs: what is sent, who is asked, and what was said so far. */
interface Sending {
  readonly o: OwnWalletDoors;
  readonly ledger: LedgerForSending;
  readonly mine: OnItsWay;
  readonly expected: ChainCall;
  readonly now: () => number;
  readonly stillWanted: () => boolean;
  readonly handed: Handed;
  readonly way: FeeAndSubmit;
  /** Whether this very transaction has left the wallet; `handed` may be shared by the sends of one window. */
  left: boolean;
}

/** Marks the transaction as handed over, once: from here it may land, whatever anyone answers. */
const handOver = (s: Sending): void => {
  if (s.left) return;
  s.way.handedOver?.();
  s.left = true;
  s.handed.over = true;
};

/** What the network said when it refused a transaction. */
export const networkSaid = (refusal: { readonly text: string }): string =>
  `the network did not take it (${refusal.text})`;

/**
 * Sends a call finished elsewhere. Until a wallet just opened has read past the fork, its facade refuses these bytes, so
 * they go to the node by the facade's own client: the call spends nothing of this wallet and need not wait for that read.
 */
export const sentAsFinished = async (
  f: Pick<OwnWalletFacade, 'state' | 'adoptTransaction' | 'submitTransaction' | 'submissionService'>,
  paid: string
): Promise<unknown> => {
  const bytes = fromBase64(paid);
  if (await actsOnThisWalletsLedger(f, 0)) return f.submitTransaction(f.adoptTransaction(bytes, 'Finalized'));
  return f.submissionService.submitTransaction(readAsFinished(bytes), 'Finalized');
};

/** The paid transaction handed to whoever submits it. */
const submitPaid = async (s: Sending, facade: () => Promise<OwnWalletFacade>, paid: string, tx: FinalizedTx | null) => {
  const straight = async (): Promise<unknown> => {
    const f = await facade();
    return tx === null ? sentAsFinished(f, paid) : f.submitTransaction(tx);
  };
  if (s.way.submit === undefined) return straight();
  return submittedOrStraight(s, paid, straight);
};

/** What the fee payer's part of a send came to: landed, or why it did not, in words the person is shown (null: it could not pay now). */
type PayerPart =
  | { readonly landed: true }
  | { readonly refused: string | null; /** Its answer said that it sent nothing. */ readonly sentNothing?: true };

/** When a payer that said no can pay again, if it named a time. */
const canPayAgainAt = (e: unknown): number | null => {
  const until = fieldOf(fieldOf(e, 'body'), 'until');
  return typeof until === 'number' && Number.isFinite(until) ? until : null;
};

/** Why a payer did not pay, in its own words and with when it can again, if it said; null when nobody answered. */
const whyNotPaid = (e: unknown): string | null => {
  if (serviceNotReached(e)) return null;
  const until = canPayAgainAt(e);
  return until === null ? said(e) : `${said(e)} It can pay for you again at ${new Date(until).toLocaleTimeString()}.`;
};

/** Whether the payer itself said no, in its own words: a gateway's error, a silence or a late answer says nothing of a fee. */
const saidNo = (e: unknown): boolean => typeof fieldOf(e, 'error') === 'string';

/** What a payer handed back, held to this very call with only its fee added: why it is not that, or until when it can land. */
const onlyItsFee = (s: Sending, back: string): { readonly refused: string } | { readonly until: number | null } => {
  try {
    const paid = s.ledger.Transaction.deserialize('signature', 'proof', 'binding', fromBase64(back));
    const refused = onlyTheFeeAddedRefusal(s.mine.tx, paid);
    return refused === null ? { until: deadlineOf(paid) } : { refused };
  } catch {
    return { refused: 'it is not a transaction this wallet can read' };
  }
};

const reached = (node: NonNullable<OwnWalletDoors['node']>): Promise<NodeForSending> =>
  node().catch((e: unknown) => {
    throw nothing(`this wallet could not get ready to send the call (${said(e)})`);
  });

const opened = (s: Sending): Promise<OwnWalletFacade> =>
  s.o.facade().catch((e: unknown) => {
    throw nothing(`this wallet could not be opened to send the call (${said(e)})`);
  });

/**
 * The fee payer asked, what it hands back held to only its fee added, and sent. No answer of a payer ends the send, and
 * none is read as nothing sent: the payer has held a transaction it can send.
 */
async function paidByThePayer(s: Sending, sponsor: NonNullable<FeeAndSubmit['sponsor']>): Promise<PayerPart> {
  if (!s.stillWanted()) throw nothing('the window was stopped before the call was sent');
  /* Opened before anybody is asked: a wallet that cannot send must not have a fee paid for it. */
  const node = s.way.submit === undefined && s.o.node !== undefined ? await reached(s.o.node) : null;
  try {
    return await paidAndSent(s, sponsor, node);
  } finally {
    await node?.close().catch((e: unknown) => {
      console.warn(`the connection to the node did not close: ${whySending(e)}`);
    });
  }
}

/** The payer's part, sent by `node` when there is one, and by the wallet opened whole when there is not. */
async function paidAndSent(
  s: Sending,
  sponsor: NonNullable<FeeAndSubmit['sponsor']>,
  node: NodeForSending | null
): Promise<PayerPart> {
  const facade = s.way.submit === undefined && node === null ? await opened(s) : null;
  await s.way.ready?.();
  /* When a fee would end is kept before the payer is asked, so no second press asks for another while it can land. */
  await s.way.kept?.feeAdded(null).catch((e: unknown) => {
    throw nothing(`this wallet could not keep its record of the payment (${said(e)})`);
  });
  handOver(s);
  let back: Awaited<ReturnType<typeof sponsor>>;
  try {
    back = await withinItsTime(
      sponsor(s.mine.bytes, s.expected),
      s.way.payerAnswersWithinMs ?? A_WALLET_WAITS_FOR_ITS_FEE_MS,
      () => {
        throw new Error('it gave no answer');
      }
    );
  } catch (e) {
    if (neverLeft(e)) throw e;
    if (await seenLanded(s.o, s.mine)) return { landed: true };
    /* A payer that said no added no fee, so the next press may ask it again; a write that fails only makes it wait. */
    if (saidNo(e)) await Promise.allSettled([s.way.kept?.payerSaidNo(canPayAgainAt(e))]);
    return { refused: whyNotPaid(e), ...(saidNo(e) && saysNothingWasSent(e) ? { sentNothing: true as const } : {}) };
  }
  const paid = onlyItsFee(s, back.tx);
  if ('refused' in paid)
    return { refused: `what the fee payer handed back is not the call with only its fee: ${paid.refused}` };
  /* The longest a fee lives is kept already, so an end that cannot be kept only makes a second press wait longer. */
  if (paid.until !== null) await Promise.allSettled([s.way.kept?.feeAdded(paid.until)]);
  if (!s.stillWanted()) throw new MayStillLand('the window was stopped before this wallet sent the call');
  const ended = await submittedAndSeen(s.o, s.mine, () =>
    node === null ? submitPaid(s, async () => facade ?? s.o.facade(), back.tx, null) : node.send(back.tx)
  );
  if ('landed' in ended) return ended;
  /* An anchor the account outran is made again, so nobody is asked to pay for this one. */
  if (s.expected.circuit === 'anchor' && callNoLongerRuns(ended.refusal))
    throw refusedAsOutrun(new MayStillLand(networkSaid(ended.refusal)));
  return { refused: networkSaid(ended.refusal) };
}

/**
 * The same bytes, their fee paid from the person's own DUST. Only a refusal at the network's door of a transaction no
 * payer has held says nothing was sent.
 */
async function paidByThePerson(s: Sending, asked: boolean, before: string | null): Promise<void> {
  const { offer, ownWalletChosen } = s.way;
  if (ownWalletChosen !== true && offer === undefined) {
    throw nothing(
      `${before === null ? '' : `the fee payer did not pay for this call (${before}), and `}nobody could be asked ` +
        'whether to pay the fee from their own DUST'
    );
  }
  const ended = await paidFromOwnDust(s.o, s.mine.bytes, {
    now: s.now,
    stillWanted: s.stillWanted,
    ...(offer === undefined ? {} : { confirm: (fee: bigint) => offer(fee, before) }),
    handedOver: () => handOver(s),
    send: (facade, paid) =>
      submittedAndSeen(s.o, s.mine, () =>
        submitPaid(s, async () => facade, s.way.submit === undefined ? '' : toBase64(paid.serialize()), paid)
      )
  });
  if ('landed' in ended) {
    /* Told only once the call has gone, so the window never says the person's DUST paid for a call it did not send. */
    if (asked) s.way.ownDustPaid?.();
    return;
  }
  if (ended.refusal.when === 'later') {
    /* The node gives no code for a second fee from DUST that a waiting one already spends, so the likely reason is told. */
    throw new MayStillLand(
      `${networkSaid(ended.refusal)}. If your wallet paid another fee in the last minute, its DUST was still in use: ` +
        'wait a minute before you try again'
    );
  }
  if (dustWasJustUsed(ended.refusal))
    throw new OwnFeeNotPaid('just-used', 'your DUST was just used for the last fee; try again in a minute');
  const notPaid = new OwnFeeNotPaid(
    'not-paid',
    `${networkSaid(ended.refusal)}. Nothing was paid and nothing was sent`,
    networkSaid(ended.refusal)
  );
  throw callNoLongerRuns(ended.refusal) ? refusedAsOutrun(notPaid) : notPaid;
}

/** Who else holds a copy of a call this wallet did not pay for, and until when it can land, if its time to live can be read. */
const heldElsewhere = (mine: OnItsWay, aPayer: boolean, sentNothing: boolean): string => {
  const until = deadlineOf(mine.tx);
  if (aPayer && sentNothing) {
    const lands = until === null ? '' : `, until ${new Date(until).toLocaleTimeString()}`;
    return `a fee payer was asked and said it sent nothing. It has seen this call, so only if it sends it after all can it land${lands}`;
  }
  const holder = aPayer ? 'a fee payer was asked and holds a copy of it' : 'an earlier press handed a copy of it over';
  return until === null ? holder : `${holder}, which it can send until ${new Date(until).toLocaleTimeString()}`;
};

/**
 * Sends one transaction this wallet built: a fee payer is asked first unless the person chose their own wallet, and
 * whatever it answers the person's own DUST is offered for the same bytes.
 *
 * @throws FeeRefused when nothing left this wallet, or the network refused at its door what no payer had held.
 * @throws MayStillLand for every other ending that is not on the chain.
 */
export async function sentFromTheOwnWallet(
  o: OwnWalletDoors,
  tx: string,
  expected: ChainCall,
  now: () => number,
  stillWanted: () => boolean,
  handed: Handed,
  way: FeeAndSubmit = {}
): Promise<void> {
  const { ledger, mine } = await finishedHere(o, tx, expected);
  const s: Sending = { o, ledger, mine, expected, now, stillWanted, handed, way, left: false };
  const payer = way.ownWalletChosen === true || way.kept?.payerNotAsked !== undefined ? undefined : way.sponsor;
  let sentNothing = false;
  let before: string | null = way.kept?.payerNotAsked ?? null;
  if (payer !== undefined) {
    const part = await paidByThePayer(s, payer);
    if ('landed' in part) return;
    before = part.refused;
    sentNothing = part.sentNothing === true;
  } else await way.ready?.();
  try {
    await paidByThePerson(s, payer !== undefined, before);
  } catch (e) {
    if (e instanceof OwnFeeNotPaid && e.why === 'too-little-dust') handed.noDust = true;
    /* Bytes a payer, or an earlier press, had in hand may land whatever this press was told. */
    if (!(e instanceof FeeRefused) || (payer === undefined && way.kept?.heldBefore !== true)) throw e;
    const why = said(new Error(e.reason));
    const paid =
      way.wentBefore?.() === true
        ? 'You paid nothing for this step (the steps before it went through, and their fees are paid)'
        : 'You paid nothing for this step';
    throw new MayStillLand(
      `${before === null ? why : `${before.replace(/\.\s*$/u, '')}. Then ${why}`}. ${paid}, but ${heldElsewhere(mine, payer !== undefined, sentNothing)}`,
      { cause: e }
    );
  }
}

/** Whether the chain holds the call, in any outcome. @throws when the chain cannot be read */
async function onTheChainAlready(o: Pick<OwnWalletDoors, 'chain'>, mine: OnItsWay): Promise<boolean> {
  if (o.chain === undefined) throw new Error('this wallet cannot read the chain here');
  const part = ownPartOf(await answerFor(mine.identifiers, o.chain.status), mine.parts);
  if (part === 'unread') throw new Error('this wallet could not read whether the chain holds the call');
  return part !== 'not-yet';
}

/*
 * Hands the paid call to the company's own service; when that service is not reached, the chain is read for it first and
 * the wallet sends it only if absent. A service that answered, in any way, is never gone around.
 */
async function submittedOrStraight(s: Sending, paid: string, straight: () => Promise<unknown>): Promise<void> {
  try {
    await s.way.submit?.(paid);
  } catch (e) {
    if (!serviceNotReached(e)) throw new MayStillLand(said(e), { cause: e });
    if (e.nothingWasSent !== true) {
      const there = await onTheChainAlready(s.o, s.mine).catch((x: unknown) => {
        throw new MayStillLand(`${said(e)}, and ${said(x)}, so this wallet sent nothing more`, { cause: x });
      });
      if (there) return;
    }
    /* That service may hold this very call: a refusal of the wallet's own copy says nothing about the first. */
    await straight().catch((x: unknown) => {
      throw e.nothingWasSent === true ? x : new MayStillLand(said(x), { cause: x });
    });
    s.way.unreached?.();
  }
}

/** The hand-over's way for one window: the wallet is opened for each send and stopped after it. */
export const straightFromTheOwnWallet =
  (
    own: () => OwnWalletDoors,
    now: () => number,
    stillWanted: () => boolean,
    handed: Handed = { over: false },
    way: FeeAndSubmit = {}
  ) =>
  async (tx: string, expected: ChainCall, kept?: CallKept): Promise<void> => {
    const o = own();
    try {
      await sentFromTheOwnWallet(
        o,
        tx,
        expected,
        now,
        stillWanted,
        handed,
        kept === undefined ? way : { ...way, kept }
      );
    } finally {
      await o.stop?.().catch(() => undefined);
    }
  };
