/**
 * The one way a transaction leaves this wallet: finished here, its fee added by a fee payer or paid from the person's own
 * DUST, sent by the wallet, and its ending read from the chain.
 */
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import { A_WALLET_WAITS_FOR_ITS_FEE_MS, withinItsTime } from 'vaults-core/midnight/payer-time.js';
import {
  callNoLongerRuns,
  dustWasJustUsed,
  type PoolRefusal,
  proofNotValid
} from 'vaults-core/midnight/pool-refusal.js';
import {
  type CallKept,
  type ChainCall,
  MayStillLand,
  PROOF_NOT_TAKEN,
  proofWasRefused,
  refusedAsOutrun,
  refusedForItsProof,
  saysNothingWasSent,
  serviceNotReached
} from 'vaults-web-shared/hand-over.js';

import { onlyTheFeeAddedRefusal } from './a-sponsored-call-held-to-its-fee-only.js';
import { FeeRefused, OwnFeeNotPaid, said } from './fee-refused.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import {
  type AskedAbout,
  type Ended,
  FailedOnTheChain,
  type LedgerForSending,
  ownPartsOf,
  type OwnWalletDoors,
  type TakenElsewhere
} from './own-wallet.js';
import { seenLanded } from './seen-landed.js';
import { answerFor, ownPartOf } from './seen-on-the-chain.js';
import { networkSaid, submittedAndSeen } from './submitted-and-seen.js';
import { arrivesFinished, notWhatIsSentRefusal } from './what-is-sent-straight.js';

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
  /** Told when the network refused the call's own proof, after `handedOver`: no copy of it can ever land. */
  readonly refusedForGood?: () => void;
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

/** One finished transaction on its way: its bytes, what the chain knows it by, and which parts of it are its own. */
interface OnItsWay extends AskedAbout {
  readonly bytes: string;
  readonly tx: SubmittedTransaction;
}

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

/** Whether a failure left this device: a company that changed while the call was made ready stops it before it goes. */
const neverLeft = (e: unknown): boolean => fieldOf(e, 'thisSendNotSent') === true;

/** One send as it runs: what is sent, who is asked, and what was said so far. */
interface Sending {
  readonly o: OwnWalletDoors;
  readonly ledger: LedgerForSending;
  readonly mine: OnItsWay;
  readonly expected: ChainCall;
  readonly stillWanted: () => boolean;
  readonly handed: Handed;
  readonly way: FeeAndSubmit;
  /** Whether this very transaction has left the wallet; `handed` may be shared by the sends of one window. */
  left: boolean;
  /** What `handed` said before this very transaction left; null while a payer may hold it. */
  overBefore: boolean | null;
}

/** Marks the transaction as handed over, once: from here it may land, whatever anyone answers. */
const handOver = (s: Sending): void => {
  if (s.left) return;
  s.way.handedOver?.();
  s.left = true;
  s.overBefore = s.handed.over;
  s.handed.over = true;
};

/** The transaction did not leave after all, and nobody else holds it. */
const notHandedOver = (s: Sending): void => {
  if (s.overBefore === null) return;
  s.left = false;
  s.handed.over = s.overBefore;
};

/** The network refused the call's own proof: every copy carries it, so nobody is asked for a fee and none can land. */
const badProof = (s: Sending, refusal: PoolRefusal): FeeRefused => {
  s.way.refusedForGood?.();
  return refusedForItsProof(
    new FeeRefused(`${PROOF_NOT_TAKEN}. Try again.`, PROOF_NOT_TAKEN, { cause: new Error(networkSaid(refusal)) })
  );
};

/** Whether a send ended in that refusal. */
const isBadProof = (e: unknown): e is FeeRefused => e instanceof FeeRefused && proofWasRefused(e);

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

/**
 * How a send of what a payer has paid for ended in an error. The payer can send it too, so it may land unless the chain
 * itself has said that it failed, or the network that its proof does not hold.
 */
const mayHaveLeft = (cause: unknown): Error =>
  cause instanceof MayStillLand || cause instanceof FailedOnTheChain || isBadProof(cause)
    ? cause
    : new MayStillLand(cause instanceof FeeRefused ? cause.reason : said(cause), { cause });

/** Whether the chain holds the call, in any outcome. @throws when the chain cannot be read */
async function onTheChainAlready(o: Pick<OwnWalletDoors, 'chain'>, mine: OnItsWay): Promise<boolean> {
  if (o.chain === undefined) throw new Error('this wallet cannot read the chain here');
  const part = ownPartOf(await answerFor(mine.identifiers, o.chain.status), mine.parts);
  if (part === 'unread') throw new Error('this wallet could not read whether the chain holds the call');
  return part !== 'not-yet';
}

/**
 * Hands the paid call to the company's own service. When that service is not reached, the chain is read for the call first,
 * and the wallet sends it only if absent. A service that answered, in any way, is never gone around.
 */
async function handedToTheService(
  s: Sending,
  submit: NonNullable<FeeAndSubmit['submit']>,
  paid: string
): Promise<TakenElsewhere> {
  try {
    await submit(paid);
    return 'taken';
  } catch (e) {
    if (!serviceNotReached(e)) throw new MayStillLand(said(e), { cause: e });
    if (e.nothingWasSent === true) return { mayBeHeld: false };
    const there = await onTheChainAlready(s.o, s.mine).catch((x: unknown) => {
      throw new MayStillLand(`${said(e)}, and ${said(x)}, so this wallet sent nothing more`, { cause: x });
    });
    return there ? 'taken' : { mayBeHeld: true };
  }
}

/** What that service threw is no refusal of the network: whoever sends says that by its answer. */
const noRefusal = (): null => null;

/** A call a payer paid for, sent by the company's own service, or by the wallet's own node when that is not reached. */
const sentByTheService = (s: Sending, paid: string): Promise<Ended> =>
  submittedAndSeen(
    s.o,
    s.mine,
    async () => {
      const taken = await handedToTheService(s, async (tx) => s.way.submit?.(tx), paid);
      if (taken === 'taken') return undefined;
      const ended = await s.o.node(s.mine, async () => paid);
      if ('refusal' in ended && taken.mayBeHeld && !proofNotValid(ended.refusal))
        throw new MayStillLand(networkSaid(ended.refusal));
      s.way.unreached?.();
      return ended;
    },
    noRefusal
  );

/** What the fee payer handed back, held to this very call with only its fee added, as base64. */
interface PaidFor {
  readonly tx: string;
}

/**
 * The fee payer asked, and what it paid for sent, by the wallet's node or by the company's own service. No answer of a payer
 * ends the send, and none is read as nothing sent: the payer has held a transaction it can send.
 */
async function paidByThePayer(s: Sending, sponsor: NonNullable<FeeAndSubmit['sponsor']>): Promise<PayerPart> {
  if (!s.stillWanted()) throw nothing('the window was stopped before the call was sent');
  const asked: { answer?: Promise<PayerPart | PaidFor> } = {};
  try {
    if (s.way.submit === undefined)
      /* The node's client stands before anybody is asked: a wallet that cannot send must not have a fee paid for it. */
      return partOf(
        s,
        await s.o.node(s.mine, async () => {
          asked.answer = askedToPay(s, sponsor);
          const answer = await asked.answer;
          if ('tx' in answer) return answer.tx;
          throw new Error('no call was handed over');
        })
      );
    asked.answer = askedToPay(s, sponsor);
    const answer = await asked.answer;
    return 'tx' in answer ? partOf(s, await sentByTheService(s, answer.tx)) : answer;
  } catch (e) {
    if (asked.answer === undefined) throw nothing(`this wallet could not get ready to send the call (${said(e)})`);
    /* What the asking itself threw stands as it is, and so does a no: nothing went to the node then. */
    const answer = await asked.answer;
    if ('tx' in answer) throw mayHaveLeft(e);
    return answer;
  }
}

/** What the network's answer comes to for the payer's part. */
function partOf(s: Sending, ended: Ended): PayerPart {
  if ('landed' in ended) return ended;
  if (proofNotValid(ended.refusal)) throw badProof(s, ended.refusal);
  /* An anchor the account outran is made again, so nobody is asked to pay for this one. */
  if (s.expected.circuit === 'anchor' && callNoLongerRuns(ended.refusal))
    throw refusedAsOutrun(new MayStillLand(networkSaid(ended.refusal)));
  return { refused: networkSaid(ended.refusal) };
}

/** Has the payer pay: the call with its fee, or why there is none. */
async function askedToPay(s: Sending, sponsor: NonNullable<FeeAndSubmit['sponsor']>): Promise<PayerPart | PaidFor> {
  await s.way.ready?.();
  /* When a fee would end is kept before the payer is asked, so no second press asks for another while it can land. */
  await s.way.kept?.feeAdded(null).catch((e: unknown) => {
    throw nothing(`this wallet could not keep its record of the payment (${said(e)})`);
  });
  handOver(s);
  /* From here a payer may hold it, so nothing makes it unsent. */
  s.overBefore = null;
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
  return back;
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
  const { submit } = s.way;
  let unreached = false;
  const ended = await s.o.fee(s.mine.bytes, s.mine, {
    stillWanted: s.stillWanted,
    ...(offer === undefined ? {} : { confirm: (fee: bigint) => offer(fee, before) }),
    handedOver: () => handOver(s),
    notHandedOver: () => notHandedOver(s),
    ...(submit === undefined
      ? {}
      : {
          submit: async (paid: string) => {
            const taken = await handedToTheService(s, submit, paid);
            unreached = taken !== 'taken';
            return taken;
          }
        })
  });
  if ('landed' in ended && unreached) s.way.unreached?.();
  if ('landed' in ended) {
    /* Told only once the call has gone, so the window never says the person's DUST paid for a call it did not send. */
    if (asked) s.way.ownDustPaid?.();
    return;
  }
  if (proofNotValid(ended.refusal)) throw badProof(s, ended.refusal);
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
 * @throws FeeRefused when nothing left this wallet, or the network refused at its door the proof, or what no payer had held.
 * @throws MayStillLand for every other ending that is not on the chain.
 */
export async function sentFromTheOwnWallet(
  o: OwnWalletDoors,
  tx: string,
  expected: ChainCall,
  stillWanted: () => boolean,
  handed: Handed,
  way: FeeAndSubmit = {}
): Promise<void> {
  const { ledger, mine } = await finishedHere(o, tx, expected);
  const s: Sending = { o, ledger, mine, expected, stillWanted, handed, way, left: false, overBefore: null };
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
    if (e instanceof MayStillLand || e instanceof FailedOnTheChain || isBadProof(e)) throw e;
    if (payer === undefined && way.kept?.heldBefore !== true) throw e;
    const why = said(e instanceof FeeRefused ? new Error(e.reason) : e);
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

/** The hand-over's way for one window. */
export const straightFromTheOwnWallet =
  (own: () => OwnWalletDoors, stillWanted: () => boolean, handed: Handed = { over: false }, way: FeeAndSubmit = {}) =>
  async (tx: string, expected: ChainCall, kept?: CallKept): Promise<void> => {
    const o = own();
    await sentFromTheOwnWallet(o, tx, expected, stillWanted, handed, kept === undefined ? way : { ...way, kept });
  };
