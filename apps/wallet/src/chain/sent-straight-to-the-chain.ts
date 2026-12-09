/**
 * A call sent without our service submitting it: its fee paid by our fee sponsorship, or by the person's own DUST when
 * the sponsorship cannot pay, and handed to the network by the wallet or by the company's service, so it lands once.
 */
import type {
  BalancingRecipe,
  FinalizedTx,
  SignSegment,
  UnboundTransactionRecipe,
  UnboundTx,
  WalletFacade
} from '@midnightntwrk/wallet-sdk';

import {
  type ChainCall,
  ourServiceTookNothing,
  serviceNotReached
} from '../../../../packages/web-shared/src/hand-over.js';
import { registryPutRefusal } from '../../../../src/wiring/registry-call-checks.js';
import { isVaultCallKind, movesNothing, vaultCallRefusal } from '../../../../src/wiring/vault-call-checks.js';
import {
  type CallLike,
  noPublicOffer,
  noShieldedOffer,
  onlyTheFeeAddedRefusal,
  readable,
  txOf
} from './a-sponsored-call-held-to-its-fee-only.js';
import {
  type BalanceDoors,
  base64FromBytes,
  bytesFromBase64,
  type LedgerForBalancing,
  untilItHasReadTheChain,
  whyThePaymentFailed
} from './balance-for-page.js';
import { carriedBy, NOT_ON_THIS_WALLETS_LEDGER, readOnThisWalletsLedger } from './carried.js';
import { fieldOf, isMethod } from './fields-read-off-unknown-values.js';

/**
 * The person's own wallet, as it pays a call's fee and sends it: the SDK's own facade, its dust part started, in the
 * SDK's own types so the type checker holds every call to the facade's real signature.
 */
export type OwnWalletFacade = Pick<
  WalletFacade,
  | 'dust'
  | 'state'
  | 'adoptTransaction'
  | 'balanceUnboundTransaction'
  | 'estimateTransactionFee'
  | 'signRecipe'
  | 'finalizeRecipe'
  | 'submitTransaction'
  | 'revert'
>;

/** What paying a call's fee asks of this wallet. */
export interface OwnWalletDoors {
  readonly ledger: () => Promise<LedgerForBalancing>;
  readonly facade: () => Promise<OwnWalletFacade>;
  readonly signSegment: () => SignSegment;
  readonly stop?: () => Promise<void>;
  /**
   * Whether a transaction carrying any of these identifiers is on the chain, read from the wallet's own indexer; throws
   * when unread. Absent, a call that may have reached a service that did not answer is never sent again.
   */
  readonly landed?: (identifiers: readonly string[]) => Promise<boolean>;
}

/** The wallet that pays a page's deposit, with its DUST part started too, since a call's fee is paid in DUST. */
export const ownWalletFrom = (doors: BalanceDoors): OwnWalletDoors => ({
  ledger: doors.ledger,
  signSegment: doors.signSegment,
  ...(doors.stop === undefined ? {} : { stop: doors.stop }),
  facade: async () => {
    const f = await doors.facade();
    await f.dust.start(doors.dustKeys());
    return f;
  }
});

/** How long the fee the wallet adds holds good, as the wallet pays for a page's call. */
export const FEE_TTL_MS = 20 * 60_000;

export const said = (e: unknown): string => String(fieldOf(e, 'message') ?? e).replace(/\.\s*$/u, '');
const bare = (a: unknown): string => String(a).toLowerCase().replace(/^0x/u, '');
const entryPointName = (e: unknown): string => (e instanceof Uint8Array ? new TextDecoder().decode(e) : String(e));

/**
 * Why this is not one call to `circuit` on the contract at `account` (`to` names it in the refusal) that moves no coin,
 * or null when it is: read off the proven call before the wallet adds anything to it.
 */
export function notOneCallRefusal(
  tx: unknown,
  account: string,
  circuit: string,
  to = "the company's account"
): string | null {
  const t = txOf(tx);
  if (t === null || !(t.intents instanceof Map) || !readable(t))
    return 'what this wallet built is not a transaction it can read';
  const calls: CallLike[] = [];
  for (const intent of t.intents.values()) {
    for (const a of intent.actions ?? [])
      calls.push({ address: fieldOf(a, 'address'), entryPoint: fieldOf(a, 'entryPoint') });
    if (!noPublicOffer(intent)) return 'it moves public money';
    const d = intent.dustActions;
    if (d !== undefined && d !== null && ((d.spends?.length ?? 0) > 0 || (d.registrations?.length ?? 0) > 0))
      return 'it already spends or registers DUST';
  }
  if (calls.length !== 1) return `it makes ${calls.length} calls, and this step makes one`;
  const [call] = calls;
  if (call!.entryPoint === undefined || call!.address === undefined || bare(call!.address) !== bare(account))
    return `it calls another contract than ${to}`;
  if (entryPointName(call!.entryPoint) !== circuit)
    return `it calls "${entryPointName(call!.entryPoint)}", and this step calls "${circuit}"`;
  if (!noShieldedOffer(t)) return 'it spends or makes a coin';
  if (typeof t.imbalances !== 'function') return 'what this wallet built is not a transaction it can read';
  for (const segment of [0, ...t.intents.keys()]) {
    for (const [token, imbalance] of t.imbalances(segment)) {
      if (token.tag !== 'dust' && imbalance !== 0n) return 'it owes or leaves over money that is not its fee';
    }
  }
  return null;
}

/** Which part of a balancing recipe holds the transaction the wallet adopted, and what a change to it changes. */
export interface AdoptedAs {
  readonly part: 'baseTransaction' | 'originalTransaction';
  readonly itself: string;
}
const A_CALL: AdoptedAs = { part: 'baseTransaction', itself: 'the call itself' };

/**
 * Why what the wallet adds to pay the fee is more than the fee, or null when it is not: the adopted transaction is left
 * as it was and what is added only spends DUST, no more than `shown` when given.
 */
export function addedMoreThanTheFeeRefusal(
  recipe: unknown,
  adopted: unknown,
  as: AdoptedAs,
  shown?: bigint
): string | null {
  if (typeof recipe !== 'object' || recipe === null) return 'this wallet could not read what it was about to add';
  if (fieldOf(recipe, as.part) !== adopted) return `this wallet was about to change ${as.itself}`;
  const added = dustTheFeeSpends(fieldOf(recipe, 'balancingTransaction'));
  if ('refused' in added) return added.refused;
  if (shown === undefined) return null;
  if (added.fee === null) return 'this wallet could not read the fee it was about to pay';
  return added.fee > shown ? 'this wallet was about to pay more than the fee you confirmed' : null;
}

/** `addedMoreThanTheFeeRefusal` for a call: the call is left as it was, and no fee was shown to hold the DUST to. */
export function moreThanTheFeeRefusal(recipe: unknown, call: unknown): string | null {
  return addedMoreThanTheFeeRefusal(recipe, call, A_CALL);
}

/**
 * What a transaction the wallet adds to pay a fee spends: its refusal when it does anything but spend DUST or spends
 * none; otherwise the DUST its spends pay, summed, or null when a spend's fee cannot be read.
 */
export function dustTheFeeSpends(balancing: unknown): { readonly refused: string } | { readonly fee: bigint | null } {
  const carried = carriedBy(balancing);
  if (carried === undefined || carried === null) return { refused: 'this wallet added nothing to pay the fee' };
  const fee = txOf(carried);
  if (fee === null || !readable(fee)) return { refused: 'this wallet could not read what it was about to add' };
  if (!noShieldedOffer(fee)) return { refused: 'this wallet was about to spend or make a coin as well as the fee' };
  let spends = 0;
  let total: bigint | null = 0n;
  for (const intent of fee.intents?.values() ?? []) {
    if ((intent.actions?.length ?? 0) > 0)
      return { refused: 'this wallet was about to make a call as well as pay the fee' };
    if (!noPublicOffer(intent)) return { refused: 'this wallet was about to move public money as well as pay the fee' };
    if ((intent.dustActions?.registrations?.length ?? 0) > 0)
      return { refused: 'this wallet was about to register DUST as well as pay the fee' };
    for (const spend of intent.dustActions?.spends ?? []) {
      spends += 1;
      const paid = fieldOf(spend, 'vFee');
      total = total === null || typeof paid !== 'bigint' ? null : total + paid;
    }
  }
  return spends > 0 ? { fee: total } : { refused: 'this wallet added nothing to pay the fee' };
}

/** How a call's fee is paid and where it goes, beside the person's own wallet. */
export interface FeeAndSubmit {
  /** Our fee sponsorship: hands the call back finished with only its fee added, and says when it is done with a turn it held. */
  readonly sponsor?: (
    tx: string,
    expected: ChainCall
  ) => Promise<{ readonly tx: string; readonly done?: () => Promise<void> }>;
  /** Whoever submits the finished call, as base64; absent, the person's own wallet hands it to the network. */
  readonly submit?: (finished: string) => Promise<void>;
  /** Told when the person's own DUST paid instead of the sponsorship. */
  readonly ownDustPaid?: () => void;
  /** Told when whoever submits could not be reached and the wallet handed the call to the network itself. */
  readonly unreached?: () => void;
  /** Told the moment the call leaves this wallet, once per call, so a send the page never saw is counted. */
  readonly handedOver?: () => void;
  /** The person chose to pay this call's fee from their own wallet: the sponsorship is never asked, and the choice is their yes. */
  readonly ownWalletChosen?: boolean;
  /** Asks the person whether their own DUST pays the fee, given `sponsorSaid`, the sponsorship's refusal or null. Absent, nothing is paid from it. */
  readonly offer?: (fee: bigint, sponsorSaid: string | null) => Promise<boolean>;
}

/**
 * Whether the sponsorship refused the call itself, by its own checks (`callRefused`), not only the payment: a call
 * that must not go is never offered another way to pay for it.
 */
const theCallWasRefused = (e: unknown): boolean => {
  return fieldOf(e, 'callRefused') === true || fieldOf(fieldOf(e, 'body'), 'callRefused') === true;
};

/** A send the wallet refused before handing anything to the network: nothing was paid and nothing was sent. */
export class FeeRefused extends Error {
  readonly nothingWasSent = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'FeeRefused';
  }
}

/** What one send tells its step: whether the call was handed over, and whether the wallet had too little DUST to pay for it. */
export interface Handed {
  over: boolean;
  noDust?: boolean;
}

/** Why the person's own DUST paid no fee and nothing was sent. */
export type OwnFeeUnpaid = 'declined' | 'too-little-dust' | 'not-paid';

/** The parts of the wallet's facade every payment from the person's own DUST uses. */
type PayingFacade = Pick<WalletFacade, 'dust' | 'state' | 'signRecipe' | 'finalizeRecipe'>;

/**
 * One payment of a fee from the person's own DUST, as the kind of transaction asks it: how it is adopted, balanced
 * and sent, and whether the person is shown the fee first.
 */
export interface OwnDustPayment<F extends PayingFacade, H, R extends BalancingRecipe, T> {
  /** The paying account's facade with its DUST part started. */
  readonly facade: () => Promise<F>;
  readonly signSegment: () => SignSegment;
  readonly stillWanted: () => boolean;
  /** Set as the transaction is handed over, and `noDust` when the wallet holds too little DUST to pay. */
  readonly handed: Handed;
  /** Told the moment the transaction is handed over: from then on it may have been sent. */
  readonly handedOver?: () => void;
  readonly refused: (why: OwnFeeUnpaid, message: string) => FeeRefused;
  readonly adopt: (facade: F) => H;
  /** The refusal when the transaction cannot be adopted; absent, it is refused as the fee not added. */
  readonly unadopted?: string;
  readonly adoptedAs: AdoptedAs;
  /** The deadline the fee is added with: read once, and again once the person confirms the fee. */
  readonly ttl: (handle: H) => Date;
  readonly balance: (
    facade: F,
    handle: H,
    options: { readonly ttl: Date; readonly tokenKindsToBalance: ['dust'] }
  ) => Promise<R>;
  /** The fee worked out and shown to the person, who must confirm it before anything is added. */
  readonly confirm?: {
    readonly estimate: (facade: F, handle: H, ttl: Date) => Promise<bigint>;
    readonly asked: (fee: bigint) => Promise<boolean>;
  };
  /** Gives back what the fee booked when the send is refused before it is handed over; absent, nothing is given back. */
  readonly giveBack?: (facade: F, recipe: R) => Promise<void>;
  /** What was signed and what was to be sent, in a refusal's words. */
  readonly names: { readonly signed: string; readonly sent: string };
  /** Readies the finished transaction's send; what it returns runs once the transaction is handed over. */
  readonly sender: (facade: F, finished: FinalizedTx) => () => Promise<T>;
}

/**
 * Pays a fee from the person's own DUST, adding DUST only (held to `addedMoreThanTheFeeRefusal`), and hands the finished
 * transaction over while still wanted. A refusal before the hand-over is `p.refused`, nothing sent; later failures pass as they are.
 */
export async function paidFromOwnDust<F extends PayingFacade, H, R extends BalancingRecipe, T>(
  p: OwnDustPayment<F, H, R, T>
): Promise<T> {
  const refused = (why: OwnFeeUnpaid, what: string): FeeRefused =>
    p.refused(why, `${what}, so it paid nothing and sent nothing`);
  const tooLittleDust = (): FeeRefused => {
    p.handed.noDust = true;
    return refused('too-little-dust', 'your wallet holds too little DUST to pay the network fee');
  };
  /* Nothing is booked when balancing throws: the wallet's DUST is changed only once a fee is added whole. */
  const notAdded = (e: unknown): FeeRefused =>
    whyThePaymentFailed(e) === 'not-enough'
      ? tooLittleDust()
      : refused('not-paid', `this wallet could not add the fee (${said(e)})`);
  let facade: F;
  try {
    facade = await p.facade();
  } catch (e) {
    throw refused('not-paid', `this wallet could not open its DUST to pay the fee (${said(e)})`);
  }
  await dustReadOnThisLedger(facade, p.stillWanted);
  let handle: H;
  try {
    handle = p.adopt(facade);
  } catch (e) {
    throw p.unadopted === undefined ? notAdded(e) : refused('not-paid', p.unadopted);
  }
  let ttl = p.ttl(handle);
  let shown: bigint | undefined;
  if (p.confirm !== undefined) {
    try {
      shown = await p.confirm.estimate(facade, handle, ttl);
    } catch (e) {
      throw whyThePaymentFailed(e) === 'not-enough'
        ? tooLittleDust()
        : refused('not-paid', `this wallet could not work out the fee (${said(e)})`);
    }
    if (!(await p.confirm.asked(shown)))
      throw p.refused(
        'declined',
        'you chose not to pay the fee from your own DUST, so this wallet paid nothing and sent nothing'
      );
    /* The person may take a while to answer: the deadline is read again from the time they confirmed. */
    ttl = p.ttl(handle);
  }
  let recipe: R;
  try {
    recipe = await p.balance(facade, handle, { ttl, tokenKindsToBalance: ['dust'] });
  } catch (e) {
    throw notAdded(e);
  }
  /* A finishing that fails is given back by the wallet SDK itself, so it is not given back here again. */
  let givenBackBySdk = false;
  try {
    const more = addedMoreThanTheFeeRefusal(recipe, handle, p.adoptedAs, shown);
    if (more !== null) throw refused('not-paid', more);
    let send: () => Promise<T>;
    try {
      const signed = await facade.signRecipe(recipe, p.signSegment());
      givenBackBySdk = true;
      send = p.sender(facade, await facade.finalizeRecipe(signed));
      givenBackBySdk = false;
    } catch (e) {
      /* A send earlier in the same window was handed over: what fails now is thrown as it is. */
      if (p.handed.over) throw e;
      throw refused('not-paid', `this wallet could not sign or finish ${p.names.signed} (${said(e)})`);
    }
    if (!p.stillWanted()) throw refused('not-paid', `the window was stopped before the ${p.names.sent} was sent`);
    p.handed.over = true;
    p.handedOver?.();
    return await send();
  } catch (e) {
    if (p.handed.over) throw e;
    /* The refusal is what is told: a give-back that fails does not change that nothing was sent. */
    if (p.giveBack !== undefined && !givenBackBySdk) await p.giveBack(facade, recipe).catch(() => undefined);
    throw e;
  }
}

/**
 * Pays one proven call's fee, sponsorship first unless the person chose their own wallet, and hands the call over; anything
 * refused before the hand-over is undone as `FeeRefused`, nothing paid or sent. Nothing after the hand-over is ever sent again.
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
  let ledger: LedgerForBalancing;
  try {
    ledger = await o.ledger();
  } catch (e) {
    throw new FeeRefused(
      `this wallet could not load the ledger to read the call (${said(e)}), so it paid nothing and sent nothing`
    );
  }
  let call: unknown;
  try {
    call = ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytesFromBase64(tx));
  } catch {
    throw new FeeRefused('this wallet could not read the call it built, so it paid nothing and sent nothing');
  }
  const notOne = notWhatIsSentRefusal(call, expected);
  if (notOne !== null)
    throw new FeeRefused(
      `the call is not the one this step sends: ${notOne}. This wallet paid nothing and sent nothing`
    );
  let sponsorSaid: string | null = null;
  if (way.sponsor !== undefined && way.ownWalletChosen !== true) {
    let back: { readonly tx: string; readonly done?: () => Promise<void> } | null;
    try {
      back = await way.sponsor(tx, expected);
    } catch (e) {
      if (theCallWasRefused(e)) {
        throw new FeeRefused(
          `fee sponsorship refused this call itself (${said(e)}), so nothing was paid or sent. What it says is what resolves it`
        );
      }
      if (!ourServiceTookNothing(e) && !serviceNotReached(e)) sponsorSaid = said(e);
      back = null;
    }
    if (back !== null) {
      try {
        await sentAsSponsored(o, ledger, call, back.tx, stillWanted, handed, way);
      } finally {
        await back.done?.().catch(() => undefined);
      }
      return;
    }
  }
  if (way.ownWalletChosen !== true && way.offer === undefined) {
    throw new FeeRefused(
      `${sponsorSaid === null ? '' : `fee sponsorship refused this call (${sponsorSaid}), and `}` +
        'nobody could be asked whether to pay the fee from their own DUST, so nothing was paid or sent'
    );
  }
  const offer = way.offer;
  /* Told only once the call has gone, so the window never says the person's DUST paid for a call it did not send. */
  const ownDust = way.sponsor !== undefined && way.ownWalletChosen !== true;
  await paidFromOwnDust<OwnWalletFacade, UnboundTx, UnboundTransactionRecipe, void>({
    facade: () => o.facade(),
    signSegment: () => o.signSegment(),
    stillWanted,
    handed,
    handedOver: () => way.handedOver?.(),
    refused: (_why, message) => new FeeRefused(message),
    adopt: (facade) => facade.adoptTransaction(bytesFromBase64(tx), 'Unbound'),
    adoptedAs: A_CALL,
    ttl: () => new Date(now() + FEE_TTL_MS),
    ...(offer === undefined
      ? {}
      : {
          confirm: {
            estimate: (facade, handle, ttl) => facade.estimateTransactionFee(handle, { ttl }),
            asked: (fee) => offer(fee, sponsorSaid)
          }
        }),
    balance: (facade, handle, options) => facade.balanceUnboundTransaction(handle, options),
    giveBack: (facade, recipe) => facade.revert(recipe),
    names: { signed: 'the call', sent: 'call' },
    sender: (facade, finished) => {
      const written = way.submit === undefined ? null : base64FromBytes(finished.serialize());
      return async () => {
        if (written !== null)
          await submittedOrStraight(o, way, written, finished, async () => {
            await facade.submitTransaction(finished);
          });
        else await facade.submitTransaction(finished);
        if (ownDust) way.ownDustPaid?.();
      };
    }
  });
}

/**
 * Whether the very call this wallet finished is on the chain, looked for by every identifier the ledger gives it.
 * @throws when the call names no identifier or the chain cannot be read, so nothing is sent again.
 */
export async function onTheChainAlready(o: Pick<OwnWalletDoors, 'landed'>, finished: unknown): Promise<boolean> {
  const tx = carriedBy(finished);
  const ids = fieldOf(tx, 'identifiers');
  const listed = isMethod(ids) ? ids.call(tx) : [];
  const identifiers = Array.isArray(listed) ? listed.map(String) : [];
  if (identifiers.length === 0) throw new Error('the call names no identifier this wallet can look for on the chain');
  if (o.landed === undefined) throw new Error('this wallet cannot read the chain here');
  return o.landed(identifiers);
}

/** `onTheChainAlready` for a proven call as it was handed over, read from its bytes with this wallet's own ledger. */
export async function provenOnTheChainAlready(
  o: Pick<OwnWalletDoors, 'landed' | 'ledger'>,
  tx: string
): Promise<boolean> {
  const ledger = await o.ledger();
  return onTheChainAlready(o, ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytesFromBase64(tx)));
}

/*
 * Hands the finished call to `way.submit`; when that service is not reached, the chain is read for it first and the same call
 * goes from the wallet only if absent. A service that answered, in any way, is never gone around.
 */
async function submittedOrStraight(
  o: OwnWalletDoors,
  way: FeeAndSubmit,
  written: string,
  finished: unknown,
  straight: () => Promise<void>
): Promise<void> {
  try {
    await way.submit!(written);
    return;
  } catch (e) {
    if (!serviceNotReached(e)) throw e;
    const read = async (): Promise<boolean> => {
      try {
        return await onTheChainAlready(o, finished);
      } catch (x) {
        throw new Error(
          `${said(e)}, and ${said(x)}, so this wallet sent nothing more. ` +
            'Do not send it again: open it later, and it will say where it stands on the chain.',
          { cause: x }
        );
      }
    };
    if (e.nothingWasSent !== true && (await read())) return;
    try {
      await straight();
    } catch (x) {
      if (await read().catch(() => false)) return;
      throw x;
    }
    way.unreached?.();
  }
}

/* The call the sponsorship handed back, held to `onlyTheFeeAddedRefusal` and then handed over. Nothing here pays anything of the person's. */
async function sentAsSponsored(
  o: OwnWalletDoors,
  ledger: LedgerForBalancing,
  call: unknown,
  back: string,
  stillWanted: () => boolean,
  handed: Handed,
  way: FeeAndSubmit
): Promise<void> {
  let finished: unknown;
  try {
    finished = ledger.Transaction.deserialize('signature', 'proof', 'binding', bytesFromBase64(back));
  } catch {
    throw new FeeRefused('the fee sponsorship handed back a call this wallet cannot read, so it sent nothing');
  }
  const more = onlyTheFeeAddedRefusal(call, finished);
  if (more !== null)
    throw new FeeRefused(
      `what the fee sponsorship handed back is not the call with only its fee: ${more}. This wallet sent nothing`
    );
  if (way.submit !== undefined) {
    if (!stillWanted()) throw new FeeRefused('the window was stopped before the call was sent, so nothing was sent');
    handed.over = true;
    way.handedOver?.();
    await submittedOrStraight(o, way, back, finished, async () => {
      const f = await o.facade();
      await f.submitTransaction(f.adoptTransaction(bytesFromBase64(back), 'Finalized'));
    });
    return;
  }
  let facade: OwnWalletFacade;
  try {
    facade = await o.facade();
  } catch (e) {
    throw new FeeRefused(`this wallet could not open to send the call (${said(e)}), so it sent nothing`);
  }
  if (!stillWanted()) throw new FeeRefused('the window was stopped before the call was sent, so nothing was sent');
  handed.over = true;
  way.handedOver?.();
  await facade.submitTransaction(facade.adoptTransaction(bytesFromBase64(back), 'Finalized'));
}

/** Why the call owes or leaves over a token that is not its DUST fee, or null when it does not. */
function owesMoreThanItsFee(tx: unknown): string | null {
  const t = txOf(tx);
  if (t === null || typeof t.imbalances !== 'function' || !(t.intents instanceof Map))
    return 'what this wallet built is not a transaction it can read';
  for (const segment of [0, ...t.intents.keys()]) {
    for (const [token, imbalance] of t.imbalances(segment)) {
      if (token.tag !== 'dust' && imbalance !== 0n) return 'it owes or leaves over money that is not its fee';
    }
  }
  return null;
}

/**
 * Why the proven call is not what `expected` says is sent, or null when it is: the one call, the registry put or the
 * vault call the service itself holds to the same table of checks.
 */
export function notWhatIsSentRefusal(tx: unknown, expected: ChainCall): string | null {
  if (expected.kind === 'account-call') return notOneCallRefusal(tx, expected.contract, expected.circuit);
  if (expected.kind === 'registry-put') return registryPutRefusal(tx, expected.contract) ?? owesMoreThanItsFee(tx);
  if (!isVaultCallKind(expected.kind)) return 'it is not a kind of call this wallet sends';
  const refused = vaultCallRefusal(expected.kind, tx, { vault: expected.contract, account: expected.account });
  return refused ?? (movesNothing(expected.kind) ? owesMoreThanItsFee(tx) : null);
}

/**
 * The hand-over's way for one window, for a call our service does not submit: the wallet is opened for each call and
 * stopped after it, and a refusal before the hand-over carries `nothingWasSent`.
 */
export const straightFromTheOwnWallet =
  (
    own: () => OwnWalletDoors,
    now: () => number,
    stillWanted: () => boolean,
    handed: Handed = { over: false },
    way: FeeAndSubmit = {}
  ) =>
  async (tx: string, expected: ChainCall): Promise<void> => {
    const o = own();
    try {
      await sentFromTheOwnWallet(o, tx, expected, now, stillWanted, handed, way);
    } finally {
      await o.stop?.().catch(() => undefined);
    }
  };

/**
 * The wallet's DUST read up to date on this wallet's ledger, or the fee refused. A part that crossed the fork while it
 * was read was read at the fork, so it is read again once the facade is on this ledger.
 */
export async function dustReadOnThisLedger(
  facade: Pick<OwnWalletFacade, 'dust' | 'state'>,
  stillWanted: (() => boolean) | undefined
): Promise<void> {
  const readUp = async (): Promise<void> => {
    try {
      await untilItHasReadTheChain([facade.dust], { stillWanted });
    } catch (e) {
      throw new FeeRefused(
        `this wallet could not read its DUST up to date (${said(e)}), so it paid nothing and sent nothing`
      );
    }
  };
  await readUp();
  if (!(await readOnThisWalletsLedger(facade, readUp))) throw new FeeRefused(NOT_ON_THIS_WALLETS_LEDGER);
}
