import type { Asset, LedgerForm } from './assets.js';
import { formatAmount, ledgerFormOf } from './assets.js';

/** What a vault holds, asked of the chain before anybody pays a fee for a proposal that spends it. */

/** `unreadable` is retried; `contradicted` means the private-note record disagrees with the chain and retrying will not help. */
export type HoldingAnswer =
  | { readonly of: 'held'; readonly amount: bigint }
  | { readonly of: 'unreadable'; readonly why: string }
  | { readonly of: 'contradicted'; readonly why: string };

/** Whether the vault can make each payment, in order, as the chain says it holds its money now. */
export type FitAnswer =
  | { readonly of: 'fits' }
  | { readonly of: 'does-not-fit'; readonly why: string }
  | { readonly of: 'unreadable'; readonly why: string }
  | { readonly of: 'contradicted'; readonly why: string };

/** Reads what one vault holds of one token in one form, and whether a list of payments fits its notes. */
export interface VaultHoldings {
  held(vault: string, form: LedgerForm, token: string): Promise<HoldingAnswer>;
  fits(vault: string, payments: readonly PaymentAsked[]): Promise<FitAnswer>;
}

/** One payment as a vault would be asked to make it. */
export interface PaymentAsked {
  readonly payee: { readonly kind: LedgerForm };
  readonly token: string;
  readonly amount: bigint;
}

/** What a proposal asks one vault to pay, and in what. */
export interface ProposalAsks {
  /** The vault that will be presented with the proposal. */
  readonly vault: string;
  /** The asset the proposal settles, from the registry the service was given. */
  readonly asset: Asset;
  /** The amount the signers approve, in the asset's smallest unit. */
  readonly total: bigint;
  /** How many payments the proposal is raised over. */
  readonly payees: bigint;
  /** Each payment, as the vault will be asked to make it. */
  readonly payments: readonly PaymentAsked[];
  /** A run sent again after its raise: a payee count that differs is told as not the list the signers approved. */
  readonly sentAgain?: boolean;
}

/** A proposal the vault cannot pay, with the vault, asset, form and amounts as properties so no caller parses the sentence. */
export class VaultCannotPayThisProposal extends Error {
  constructor(
    message: string,
    readonly vault: string,
    readonly asset: string,
    readonly form: LedgerForm | null,
    readonly held: bigint | null,
    readonly asked: bigint | null,
    readonly why:
      | 'not-the-proposal'
      | 'no-such-form'
      | 'misnamed'
      | 'short'
      | 'does-not-fit'
      | 'unreadable'
      | 'contradicted'
      | 'failed'
  ) {
    super(message);
    this.name = 'VaultCannotPayThisProposal';
  }
}

const inForm = (form: LedgerForm): string => (form === 'shielded' ? 'privately' : 'publicly');

const NOTHING_RAISED = 'Nothing was raised and no fee was spent.';

const PAYEES_DIFFER =
  'This proposal pays a different number of people than the signers approved, so it was stopped. Raise the run ' +
  'again from the approved list.';

/** What a person is told when a proposal's payee count is not the count of the payments checked for it. */
export const PAYEES_NOT_AS_APPROVED = `${PAYEES_DIFFER} ${NOTHING_RAISED}`;

const DEPOSIT = "through the vault's own deposit";

/** The refusals one proposal's checks throw, each naming its vault and asset. */
const refusalsFor = (proposal: ProposalAsks) => {
  const { asset, vault } = proposal;
  const cannot = (
    message: string,
    why: VaultCannotPayThisProposal['why'],
    form: LedgerForm | null = null,
    held: bigint | null = null,
    asked: bigint | null = null
  ): VaultCannotPayThisProposal =>
    new VaultCannotPayThisProposal(`${message} ${NOTHING_RAISED}`, vault, asset.code, form, held, asked, why);

  /* The answers a read can give that are not an amount, said the same way for both questions. */
  const notAnAnswer = (
    answer: { of: string; why?: unknown } | unknown,
    what: string,
    form: LedgerForm | null,
    asked: bigint | null
  ): VaultCannotPayThisProposal => {
    const read = typeof answer === 'object' && answer !== null ? answer : {};
    const of = 'of' in read ? read.of : undefined;
    const why = 'why' in read ? read.why : undefined;
    if (of === 'unreadable') {
      return cannot(
        `what the vault holds ${what} could not be read from the chain (${String(why)}), and a ` +
          'proposal is not raised on a guess about the money that pays it. If the chain was slow to ' +
          'answer, try again. If the same reason keeps coming back, read it: it says what is wrong (an ' +
          'indexer that is down, a vault this network does not have, or an answer this service cannot ' +
          'read), and none of those is a reason to deposit more.',
        'unreadable',
        form,
        null,
        asked
      );
    }
    if (of === 'contradicted') {
      return cannot(
        `the record of the vault's private notes disagrees with the chain (${String(why)}), ` +
          'so the vault has no balance a proposal can be raised against. Unless a deposit or a payment ' +
          'was still being written down when the vault was read, trying again does not change that: the ' +
          "record is rebuilt from the chain and the vault's payment history first, and no screen does " +
          'that today.',
        'contradicted',
        form,
        null,
        asked
      );
    }
    return cannot(
      `what the vault holds ${what} came back as something that is not an answer, and a proposal is ` +
        'not raised on a guess about the money that pays it.',
      'failed',
      form,
      null,
      asked
    );
  };

  const ask = async <T>(read: () => Promise<T>, what: string, form: LedgerForm | null, asked: bigint | null) => {
    try {
      return await read();
    } catch (cause) {
      throw cannot(
        `what the vault holds ${what} could not be established (${cause instanceof Error ? cause.message : String(cause)}), ` +
          'and a proposal is not raised on a guess about the money that pays it.',
        'failed',
        form,
        null,
        asked
      );
    }
  };

  return { cannot, notAnAnswer, ask };
};

type Refusals = ReturnType<typeof refusalsFor>;

/** What the proposal pays, summed per form and token, once each payment is checked to be the proposal's. */
function paymentsOfTheProposal(proposal: ProposalAsks, cannot: Refusals['cannot']) {
  const { asset } = proposal;
  if (proposal.payments.length === 0) {
    throw cannot('this proposal pays nobody, so there is nothing a vault could be asked to pay.', 'not-the-proposal');
  }
  const handedIn = BigInt(proposal.payments.length);
  if (handedIn !== proposal.payees) {
    const said =
      proposal.sentAgain === true
        ? PAYEES_DIFFER
        : `this proposal is raised over ${proposal.payees} payments and ${handedIn} were handed in to check against ` +
          'the vault, so what was checked is not what the signers approve.';
    throw cannot(said, 'not-the-proposal', null, handedIn, proposal.payees);
  }

  const asks = new Map<string, { form: LedgerForm; token: string; amount: bigint }>();
  let sum = 0n;
  for (const [at, payment] of proposal.payments.entries()) {
    const form = payment.payee?.kind;
    if (form !== 'shielded' && form !== 'unshielded') {
      throw cannot(
        `payment ${at + 1} on this proposal is to a payee that is neither private nor public.`,
        'not-the-proposal'
      );
    }
    const answer = ledgerFormOf(asset, form);
    if (answer.of === 'no-such-form') throw cannot(answer.why, 'no-such-form', form);
    if (payment.token !== answer.token) {
      throw cannot(
        `payment ${at + 1} on this proposal names its money as a different token from ${asset.symbol}, ` +
          `which is the token this proposal pays ${inForm(form)}. A vault pays out of the token a ` +
          'payment names, so this proposal would be approved and then refused by the vault. Its ' +
          "payments have to be drawn up again from the asset's row. A proposal already raised under " +
          'the other name cannot be paid either, and it can be withdrawn until its window opens.',
        'misnamed',
        form
      );
    }
    if (typeof payment.amount !== 'bigint' || payment.amount <= 0n) {
      throw cannot(`payment ${at + 1} on this proposal is not a positive amount.`, 'not-the-proposal', form);
    }
    sum += payment.amount;
    const key = `${form}:${payment.token}`;
    const prior = asks.get(key);
    asks.set(key, { form, token: payment.token, amount: (prior?.amount ?? 0n) + payment.amount });
  }
  /* One proposal pays one token in one form; a run with both kinds of payee is two proposals. */
  if (new Set([...asks.values()].map((a) => a.form)).size > 1) {
    throw cannot(
      'this proposal mixes private and public payments. One run pays one token in one form: raise the ' +
        'private payees and the public payees as two runs, each approved on its own.',
      'not-the-proposal'
    );
  }
  if (sum !== proposal.total) {
    throw cannot(
      `this proposal's payments add up to ${formatAmount(sum, asset)} ${asset.symbol} and the signers ` +
        `would approve ${formatAmount(proposal.total, asset)} ${asset.symbol}.`,
      'not-the-proposal'
    );
  }
  return asks;
}

/** Refuses what the vault's reads say it cannot pay, or a read that gave no answer. */
async function refuseWhatTheReadsSayIsShort(
  reader: VaultHoldings,
  proposal: ProposalAsks,
  readFor: readonly LedgerForm[],
  asks: ReturnType<typeof paymentsOfTheProposal>,
  refusals: Refusals
): Promise<void> {
  const { asset, vault } = proposal;
  const { cannot, notAnAnswer, ask } = refusals;
  const read = new Set(readFor);
  for (const { form, token, amount } of asks.values()) {
    if (!read.has(form)) continue;
    const what = `of ${asset.symbol} ${inForm(form)}`;
    const answer = await ask(() => reader.held(vault, form, token), what, form, amount);
    if (answer?.of !== 'held' || typeof answer.amount !== 'bigint' || answer.amount < 0n) {
      throw notAnAnswer(answer, what, form, amount);
    }
    if (answer.amount < amount) {
      throw cannot(
        `the vault holds ${formatAmount(answer.amount, asset)} ${asset.symbol} ${inForm(form)} and this ` +
          `proposal asks it to pay ${formatAmount(amount, asset)}. Deposit at least ` +
          `${formatAmount(amount - answer.amount, asset)} ${asset.symbol} into the vault ${inForm(form)}, ` +
          `${DEPOSIT}, then raise the proposal again.`,
        'short',
        form,
        answer.amount,
        amount
      );
    }
  }

  const asked = proposal.payments.filter((p) => read.has(p.payee.kind));
  if (asked.length === 0) return;
  const askedSum = asked.reduce((a, p) => a + p.amount, 0n);
  const what = `of ${asset.symbol}`;
  const fit = await ask(() => reader.fits(vault, asked), what, null, askedSum);
  if (fit?.of === 'fits') return;
  if (fit?.of === 'does-not-fit') {
    const privately = asked.some((p) => p.payee.kind === 'shielded');
    const reason = String(fit.why).replace(/[.\s]+$/, '');
    throw cannot(
      privately
        ? `the vault holds enough ${asset.symbol} in total, but its notes cannot make each payment in turn ` +
            `(${reason}). A private payment is made from one note at least its size, and paying does not ` +
            'combine notes, so every payment the present notes cannot cover needs a note of its own. ' +
            `Deposit those ${DEPOSIT}, then raise the proposal again.`
        : `the vault cannot make each payment in turn (${reason}). Read what it holds again, then raise ` +
            'the proposal again.',
      'does-not-fit',
      null,
      null,
      askedSum
    );
  }
  throw notAnAnswer(fit, what, null, askedSum);
}

/**
 * Refuses, before any fee, a proposal whose payments are not the proposal or that the vault cannot pay.
 * @throws VaultCannotPayThisProposal naming why; a failed or unreadable read is a refusal, never money short.
 */
export async function refuseWhatTheVaultCannotPay(
  reader: VaultHoldings,
  proposal: ProposalAsks,
  readFor: readonly LedgerForm[] = ['shielded', 'unshielded']
): Promise<void> {
  const refusals = refusalsFor(proposal);
  const asks = paymentsOfTheProposal(proposal, refusals.cannot);
  await refuseWhatTheReadsSayIsShort(reader, proposal, readFor, asks, refusals);
}
