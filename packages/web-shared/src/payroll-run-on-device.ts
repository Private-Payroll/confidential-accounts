/**
 * Payroll runs and their retries, raised and sent from this device: made from the company's records here, and refused
 * before anything is built unless the payments are the proposal's and the vault can pay them.
 */
import {
  type AssetId,
  type AssetRegistry,
  assets as theAssets,
  type LedgerForm,
  symbolOf
} from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import {
  DEVICE_RAISE_VERSION,
  type PaymentChecked,
  paymentsCheckedDigest,
  WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED
} from '../../../src/core/device-raise.js';
import { paysCommitmentOf } from '../../../src/core/proposal-filing.js';
import {
  type PaymentAsked,
  refuseWhatTheVaultCannotPay,
  type VaultHoldings
} from '../../../src/core/vault-holdings.js';
import type { RaiseRunOrder } from './governed-call-builder.js';
import {
  filerHere,
  type GovernedCallDoors,
  onChainHere,
  opensFor,
  type RoundOnThePage,
  theRoundAsked,
  waitFor
} from './governed-call-on-device.js';
import { handedOver } from './hand-over.js';
import {
  legPaymentsHere,
  NotMadeHere,
  raiseOrderHere,
  retryOrderHere,
  retryPaymentsHere
} from './material-made-here.js';
import { raiseRetryHere } from './retry-raised-here.js';
import { type LegRaiseDoors, raiseLegHere } from './run-raised-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';

/** A proposal written down and not yet sent, as the service hands it to the device that builds it. */
export interface RaiseOrderOnTheWire {
  readonly proposalId: string;
  readonly chainId: string;
  readonly order: RaiseRunOrder;
  /** The commitment the proposal's filing carries to what it pays; the payments the vault is checked for are held to it. */
  readonly pays: string;
}

/** A retry written down and not yet sent: its proposal, and the people it pays as positions in the leg. */
export interface RetryOrderOnTheWire extends RaiseOrderOnTheWire {
  readonly indices: readonly number[];
}

/** What raising one leg asks its vault to pay: a kind, a token and an amount per payment, and nothing about who is paid. */
export interface LegPaymentsOnTheWire {
  readonly asset: string;
  /** The form the leg pays in: privately from notes, or publicly from the vault's balance. */
  readonly form?: LedgerForm;
  readonly payments: readonly PaymentChecked<string, string>[];
}

/** What a raise or a retry is built from and checked against, each made on this device. */
interface MadeHereDoors {
  legPayments(
    runId: string,
    viewingKey: KeysHeld,
    which?: { asset?: string; form?: LedgerForm }
  ): Promise<LegPaymentsOnTheWire>;
  retryPayments(
    runId: string,
    viewingKey: KeysHeld,
    indices: readonly number[],
    which?: { asset?: string; form?: LedgerForm }
  ): Promise<LegPaymentsOnTheWire>;
  raiseOrder(
    runId: string,
    viewingKey: KeysHeld,
    which?: { asset?: string; form?: LedgerForm }
  ): Promise<RaiseOrderOnTheWire>;
  retryOrder(
    runId: string,
    viewingKey: KeysHeld,
    proposalId: string,
    which?: { asset?: string; form?: LedgerForm }
  ): Promise<RetryOrderOnTheWire>;
}

/** Everything a raise or a retry is made from, from the company's records this device opens. */
const madeFromTheRecords = (records: CompanyRecordsHere, accountId: string): MadeHereDoors => ({
  legPayments: (runId, viewingKey, which) => legPaymentsHere(records, accountId, runId, viewingKey, which),
  retryPayments: (runId, viewingKey, indices, which) =>
    retryPaymentsHere(records, accountId, runId, viewingKey, indices, which),
  raiseOrder: (runId, viewingKey, which) => raiseOrderHere(records, accountId, runId, viewingKey, which),
  retryOrder: (runId, viewingKey, proposalId, which) =>
    retryOrderHere(records, accountId, runId, viewingKey, proposalId, which)
});

/** What this device makes a raise or a retry from: the company's records, and nothing else. */
const madeFor = (doors: GovernedCallDoors): MadeHereDoors => {
  if (doors.records === undefined) {
    throw new NotMadeHere(
      "This page cannot read the company's records, so it cannot make a raise or a retry here. Reload " +
        'the page to get the current version.'
    );
  }
  return madeFromTheRecords(doors.records, doors.accountId);
};

/* What is sent again must be a raise of the proposal it names; anything else is refused before the worker is asked. */
function refuseAnOrderThatIsNotThisRaise(order: RaiseOrderOnTheWire): void {
  const o = order.order as { circuit?: unknown; proposal?: unknown };
  if (o.circuit !== 'propose' || String(o.proposal).toLowerCase() !== String(order.chainId).toLowerCase()) {
    throw new Error(
      'what the company handed this device is not the proposal it wrote down. Nothing was built or sent.'
    );
  }
}

/* Which leg a call names: its token, and its form only where the run pays that token both privately and publicly. */
const legAsked = (input: { asset?: string; form?: LedgerForm }): { asset?: string; form?: LedgerForm } => ({
  ...(input.asset === undefined ? {} : { asset: input.asset }),
  ...(input.form === undefined ? {} : { form: input.form })
});

/**
 * Builds the proposal written down from the company's records here, checks the vault as it is now, sends it and waits for
 * the chain to hold it; the service is told nothing of what it pays.
 */
export async function sendRaiseFromDevice(
  doors: RaiseDoors,
  input: {
    runId: string;
    viewingKey: KeysHeld;
    asset?: string;
    form?: LedgerForm;
  }
): Promise<RoundOnThePage> {
  const { service } = doors;
  const asked = legAsked(input);
  const order = await madeFor(doors).raiseOrder(input.runId, input.viewingKey, asked);
  refuseAnOrderThatIsNotThisRaise(order);
  doors.progress?.('checking-the-vault');
  await refuseALegTheVaultCannotPay(doors, {
    runId: input.runId,
    viewingKey: input.viewingKey,
    ...asked,
    vault: order.order.run.vault,
    order
  });
  return buildAndSend(doors, order, input.viewingKey, (tx) =>
    service.send(order.proposalId, { tx, version: DEVICE_RAISE_VERSION, filer: filerHere(doors) })
  );
}

/* Builds and proves what the service wrote down, hands it to `send` (or the wallet, or the company's own service), and waits for the chain. */
async function buildAndSend(
  doors: GovernedCallDoors,
  order: RaiseOrderOnTheWire,
  viewingKey: KeysHeld,
  send: (tx: string) => Promise<RoundOnThePage>
): Promise<RoundOnThePage> {
  const opened = await opensFor(doors)(order.proposalId, viewingKey, true);
  doors.progress?.('reading-the-chain');
  const chain = await doors.service.callState(doors.accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    order: order.order,
    material: doors.material,
    chain,
    opened
  });
  doors.progress?.('sending');
  const answer = await handedOver(doors.handOver, {
    tx,
    call: { kind: 'account-call', contract: chain.account, circuit: order.order.circuit },
    viaService: () => send(tx),
    after: () => doors.service.standing(order.proposalId)
  });
  const sent = await onChainHere(doors, theRoundAsked(answer, order.proposalId, opened.chainId));
  if (sent.raisedAt) return sent;
  return waitFor(doors, 'this proposal', order.proposalId, (r) => Boolean(r.raisedAt), sent);
}

/** A raise also needs to know what the vault holds privately, which only this device can read. */
export interface RaiseDoors extends GovernedCallDoors {
  /** The vault's private money, read from the pool this device opens. */
  readonly holdings: VaultHoldings;
  /** The asset rows the payments are checked against. The product's own when not given. */
  readonly assets?: AssetRegistry;
}

const DIGITS = /^[0-9]+$/u;

/*
 * Whether the vault can pay this leg, privately or publicly, asked here before anything is sent: the one place it is
 * answered for both forms. A refusal writes and spends nothing; returns the digest of the payments checked.
 */
async function refuseALegTheVaultCannotPay(
  doors: RaiseDoors,
  input: {
    runId: string;
    viewingKey: KeysHeld;
    asset?: string;
    form?: LedgerForm;
    vault: string;
    order?: RaiseOrderOnTheWire;
  }
): Promise<string> {
  const leg = await madeFor(doors).legPayments(input.runId, input.viewingKey, legAsked(input));
  return refusePaymentsTheVaultCannotPay(doors, leg, input);
}

/*
 * Checks the payments made here (a leg's or a retry's) and, once a proposal is written down, that its digest and payee
 * count are these payments', so what is checked is what is sent. Returns the digest over them, in order.
 */
async function refusePaymentsTheVaultCannotPay(
  doors: RaiseDoors,
  leg: LegPaymentsOnTheWire,
  input: { asset?: string; form?: LedgerForm; vault: string; order?: RaiseOrderOnTheWire; sentAgain?: boolean }
): Promise<string> {
  if (
    (input.asset !== undefined && leg.asset !== input.asset) ||
    (input.form !== undefined && leg.form !== undefined && leg.form !== input.form)
  ) {
    const registry = doors.assets ?? theAssets;
    const named = (asset: string, form: LedgerForm | undefined) =>
      `${form === undefined ? '' : `${form === 'shielded' ? 'private' : 'public'} `}${symbolOf(asset, registry)}`;
    throw new Error(
      `The service returned the ${named(leg.asset, leg.form)} payments when the ` +
        `${named(input.asset ?? leg.asset, input.form)} payments were asked for. Nothing was sent for approval and no fee was spent.`
    );
  }
  const payments = leg.payments.map((p, at): PaymentAsked => {
    const kind = p.kind;
    if ((kind !== 'shielded' && kind !== 'unshielded') || !DIGITS.test(String(p.amount))) {
      throw new Error(
        `payment ${at + 1} on this run came back from the company in a shape this device cannot ` +
          'check. Nothing was raised and no fee was spent.'
      );
    }
    return { payee: { kind }, token: String(p.token), amount: BigInt(p.amount) };
  });
  const checked = paymentsCheckedDigest(leg.payments);
  let payees = BigInt(payments.length);
  if (input.order !== undefined) {
    /* Payments from the run's record, commitment from the proposal's signed record: a run changed after its proposal is refused. */
    const half = input.order.order.half as { proposalSalt?: unknown; assetBlinding?: unknown } | undefined;
    const salt = String(half?.proposalSalt ?? '');
    const assetBlinding = String(half?.assetBlinding ?? '');
    if (
      !/^[0-9a-f]{64}$/u.test(salt) ||
      !/^[0-9a-f]{64}$/iu.test(assetBlinding) ||
      paysCommitmentOf({ vault: input.vault, asset: leg.asset, payments: leg.payments }, salt, assetBlinding) !==
        String(input.order.pays).toLowerCase()
    ) {
      throw new Error(WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED);
    }
    if (!DIGITS.test(String(input.order.order.run.payees))) {
      throw new Error(
        'the proposal written down for this run does not say how many people it pays, so this device cannot ' +
          'check it. Nothing was built or sent. Reload the page and send it again. If this comes back, withdraw the ' +
          'proposal and raise the run again.'
      );
    }
    payees = BigInt(input.order.order.run.payees);
  }
  await refuseWhatTheVaultCannotPay(
    doors.holdings,
    {
      vault: input.vault,
      asset: (doors.assets ?? theAssets).require(leg.asset as AssetId),
      total: payments.reduce((a, p) => a + p.amount, 0n),
      payees,
      payments,
      sentAgain: input.sentAgain === true
    },
    ['shielded', 'unshielded']
  );
  return checked;
}

/**
 * Raises one leg of a run from this device and waits for the chain; filed with the proven raise, so a device that stops
 * part way leaves a proposal `sendRaiseFromDevice` sends again, never a second one over the same people.
 */
export async function raiseRunOnDevice(
  doors: LegRaiseDoors,
  input: Parameters<typeof raiseLegHere>[1]
): Promise<RoundOnThePage> {
  const sent = await onChainHere(doors, await raiseLegHere(doors, input));
  if (sent.raisedAt) return sent;
  return waitFor(doors, 'this proposal', sent.id, (r) => Boolean(r.raisedAt), sent);
}

/**
 * Who a retry of a stopped run pays: the people it has not paid, and nobody once a sent retry can still pay them or while
 * the run's window is open; nobody when the view could not prove who was paid. Positions in the leg.
 */
export function unpaidToRetry(
  view: {
    readonly answered: boolean;
    readonly status?: {
      readonly verified: boolean;
      readonly outstanding: readonly { readonly index: number; readonly state: string }[];
      readonly phase?: string;
      readonly stranded?: readonly { readonly index: number; readonly state: string }[];
    };
  },
  /** People a retry not yet seen on chain already covers; not offered here, since their own retry is to be sent. */
  covered: readonly number[] = []
): number[] {
  if (!view.answered || !view.status?.verified) return [];
  if (view.status.phase !== 'closed') return [];
  const taken = new Set(covered);
  return (view.status.stranded ?? [])
    .filter((p) => (p.state === 'failed' || p.state === 'unsent') && !taken.has(p.index))
    .map((p) => p.index)
    .sort((a, b) => a - b);
}

/** Builds and sends a retry written down and not yet sent, checking the vault for exactly its payments first, every time. */
export async function sendRetryFromDevice(
  doors: RaiseDoors,
  input: {
    runId: string;
    viewingKey: KeysHeld;
    asset?: string;
    form?: LedgerForm;
    proposalId: string;
  }
): Promise<RoundOnThePage> {
  const { service } = doors;
  const asked = legAsked(input);
  const order = await madeFor(doors).retryOrder(input.runId, input.viewingKey, input.proposalId, asked);
  if (order.proposalId !== input.proposalId) {
    throw new Error(
      'the retry this device was handed is not the one on record. Reload the page and try again. Nothing ' +
        'was built or sent.'
    );
  }
  refuseAnOrderThatIsNotThisRaise(order);
  doors.progress?.('checking-the-vault');
  await refusePaymentsTheVaultCannotPay(
    doors,
    await madeFor(doors).retryPayments(input.runId, input.viewingKey, order.indices, asked),
    { ...asked, vault: order.order.run.vault, order, sentAgain: true }
  );
  return buildAndSend(doors, order, input.viewingKey, (tx) =>
    service.send(order.proposalId, { tx, version: DEVICE_RAISE_VERSION, filer: filerHere(doors) })
  );
}

/**
 * Raises a retry of some of one leg's people over a tree of its own and waits for the chain; a device that stops part
 * way leaves a retry written down that `sendRetryFromDevice` sends.
 */
export async function raiseRetryOnDevice(
  doors: LegRaiseDoors,
  input: Parameters<typeof raiseRetryHere>[1]
): Promise<RoundOnThePage> {
  const sent = await onChainHere(doors, await raiseRetryHere(doors, input));
  if (sent.raisedAt) return sent;
  return waitFor(doors, 'this retry', sent.id, (r) => Boolean(r.raisedAt), sent);
}
