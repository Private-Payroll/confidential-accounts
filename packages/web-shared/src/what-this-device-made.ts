/**
 * Refuses an approval or raise unless this device made the proposal's run again from the company's records it believed
 * and the person's own wallet's reads of the chain, never from the account state the service served.
 */
import type { Ledger } from '../../../contracts/managed/contract/index.js';
import { fromHex, type Hex, toHex } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { payKeyCheckedAt, PayKeyNotOnTheChain } from '../../../src/midnight/pay-key-epochs.js';
import {
  buildOneOffRun,
  buildRetryRun,
  buildRun,
  type DetailsOfKind,
  paidOnceOfNonce,
  type PaymentFacts
} from '../../../src/midnight/payout-tree.js';
import { type Vouched, vouchedFreshOf, vouchedRefusal } from '../../../src/midnight/record-tree.js';
import {
  oneOffEntryOf,
  oneOffSaltOf,
  oneOffSecretsOf,
  type PayRecord,
  payRecordNonceOf,
  type RunIdentity
} from '../../../src/midnight/run-keys.js';
import { NO_LEG } from '../../../src/midnight/spending-policy-record.js';
import {
  type AccountStartPure,
  readersOnTheChain,
  secretRunOf,
  type VaultStartPure
} from '../../../src/midnight/vault-start.js';
import { NotMadeOnThisDevice, payKeyMadeWith } from './pay-key-made-with.js';

export { NotMadeOnThisDevice, payKeyMadeWith };

/**
 * What a payroll run's salt was made from, as its proposal seals it, and whether this device checked that head itself
 * (only where its own database of the heads it checked holds it).
 */
export type VouchedHere = Vouched & { readonly checkedHere?: boolean };

/** A payroll run, as this device rebuilt it from the company's records. */
export interface RunMadeHere {
  readonly kind: 'payroll';
  /** Every chain epoch's pay key this device holds, oldest first and null where it holds none. */
  readonly payKeys: readonly (string | null)[];
  readonly identity: RunIdentity;
  /** Every payment on the leg, in the leg's order, from the people this device believed. */
  readonly facts: readonly PaymentFacts[];
  readonly records: readonly PayRecord[];
  readonly asset: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly required: string;
  /** For a retry: the positions on the leg it pays; only these people are paid by it, so only they are checked. */
  readonly retry?: readonly number[];
  /** For a retry: the chain epoch whose pay key its payees are made under, which may be newer than its leg's. */
  readonly retryPayKeyEpoch?: number;
  /**
   * For a raise: what the company's records already account for, so what the
   * chain holds beyond it is found before a new round is sent.
   */
  readonly raising?: RaisingHere;
  /** What the person's own wallet read off the chain about this run's payments; absent, the run is refused. */
  readonly wallet?: WalletReadFacts;
}

/**
 * Facts of the account's state as the person's own wallet read them: the approval's proof binds only the open
 * proposals, so these are never taken from the account state the service serves.
 */
export interface WalletReadFacts {
  /** Every pay key epoch's commitment, oldest first. */
  readonly payKeyCommitments: readonly string[];
  readonly asked: readonly string[];
  readonly held: readonly string[];
  /** Of `asked`, those the account this one replaces holds. */
  readonly heldBefore: readonly string[];
  readonly openRounds: readonly string[];
  readonly entries: number;
}

/**
 * What a raise is checked against on the chain besides the run: every round, leaf and payment nonce of every leg the
 * company's records hold, what a repeat confirmed it repeats, and every one-off payment's own leaf and nonce.
 */
export interface RaisingHere {
  readonly period: string;
  readonly knownRounds: readonly string[];
  readonly knownLeaves: readonly string[];
  readonly knownNonces: readonly string[];
  /** Every one-off payment's leaf and nonce this device read from the company's one-off records. */
  readonly oneOffs?: { readonly leaves: readonly string[]; readonly nonces: readonly string[] };
  readonly confirmed?: { readonly of: readonly string[]; readonly chainPayments?: number };
}

/** A vault's secret run, its first or a replacement: what it is made from, so it is made again where the approval is built. */
interface SecretRunMadeHere {
  readonly kind: 'vault-secret';
  readonly vault: string;
  readonly secret: string;
  readonly readers: readonly string[];
  /** The commitment the run replaces; absent for a vault's first secret. */
  readonly previous?: string;
  readonly opensAt: string;
  readonly closesAt: string;
}

/** A one-off payment from a vault, as this device read it from its record: what the run is made again from. */
export interface OneOffMadeHere {
  readonly kind: 'transfer';
  readonly asset: string;
  /** Its one payment: the payee, the token moved and the amount. */
  readonly facts: PaymentFacts;
  /** The seed its record seals, its secrets' one source (`oneOffSecretsOf`). */
  readonly seed: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly required: string;
  /** What the person's own wallet read of the once-mark of its nonce; absent, an approval is refused. */
  readonly wallet?: { readonly asked: readonly string[]; readonly held: readonly string[] };
}

export type MadeHere = RunMadeHere | SecretRunMadeHere | OneOffMadeHere;

/** The parts of the account's ledger this check reads. */
export type AccountLedgerView = Pick<Ledger, 'proposals' | 'movements' | 'sealingKeys' | 'payKeyEpochs'>;

interface MadeHereDeps {
  readonly runPayload: (
    root: Uint8Array,
    payees: bigint,
    opensAt: bigint,
    closesAt: bigint,
    required: bigint
  ) => Uint8Array;
  /** The account's own commitment to a pay-record key. */
  readonly payKeyCommitmentOf?: (key: Uint8Array) => Uint8Array;
  /** The account's and the vault's circuits a vault's first secret run is made with. */
  readonly secretRun?: { readonly vault: VaultStartPure; readonly account: AccountStartPure };
  /** The vault's two details circuits, without which no payee's leaf can be made here. */
  readonly vaultDetails?: DetailsOfKind;
  /** The account's own salt of a run: `retrySaltOf(leg, fresh)`, the leg none unless the run pays a leg's people again. */
  readonly retrySaltOf?: (leg: Uint8Array, fresh: Uint8Array) => Uint8Array;
}

/** A run or retry made under a pay key the chain has moved on from: its payments would be found under no newer key. */
export class RunNotUnderTheNewestKey extends NotMadeOnThisDevice {
  constructor() {
    super(
      "This run was drawn before the company's pay key changed, so this device will not raise or approve it. " +
        'Withdraw it and draw it again.'
    );
    this.name = 'RunNotUnderTheNewestKey';
  }
}

/** The chain epoch the payments a run makes now are under: a retry's own, else its leg's. */
const paymentsEpochOf = (made: Pick<RunMadeHere, 'identity' | 'retryPayKeyEpoch'>): number =>
  made.retryPayKeyEpoch ?? made.identity.payKeyEpoch;

const DO_NOT = 'Do not approve it, and tell the person who raised it.';
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const digits = (what: string, v: string): bigint => {
  if (!/^[0-9]+$/u.test(String(v)))
    throw new NotMadeOnThisDevice(`what this device worked out for the ${what} is not a whole number.`);
  return BigInt(v);
};

/** What a proposal's payload is made from, as this device made it again. */
type MadeAgain = { root: Hex; payees: bigint; window: { opensAt: bigint; closesAt: bigint }; required: bigint };

/** The run this device made again, refused unless the chain stands as the approval or raise needs. */
function madeToCheck(
  opened: { readonly chainId: string; readonly made?: MadeHere },
  ledger: AccountLedgerView | null,
  when: 'approve' | 'raise'
): { readonly made: MadeHere; readonly ledger: AccountLedgerView } {
  const made = opened.made;
  if (made === undefined) {
    throw new NotMadeOnThisDevice(
      "This device did not rebuild what this proposal pays from the company's own records, " +
        (when === 'raise'
          ? "so it will not raise it. Reload the page and raise it from the company's runs."
          : "so it will not approve it. Reload the page and approve it from the company's proposals.")
    );
  }
  if (ledger === null) {
    throw new NotMadeOnThisDevice(
      "This page cannot read the company's account on the chain, so it cannot check this " +
        'proposal. Reload the page to get the current version.'
    );
  }
  if (when === 'approve' && !ledger.proposals.member(fromHex(opened.chainId))) {
    throw new NotMadeOnThisDevice(
      'The chain holds no open proposal by this name, so there is nothing to approve. Reload ' +
        'the page to see where it stands.'
    );
  }
  if (when === 'raise') {
    if (made.kind !== 'payroll' && made.kind !== 'transfer') {
      throw new NotMadeOnThisDevice('This device raises payroll runs and one-off payments here, and this is neither.');
    }
    if (ledger.proposals.member(fromHex(opened.chainId))) {
      throw new NotMadeOnThisDevice(
        'The chain already holds this proposal open, so there is nothing to send. Reload the ' +
          'page to see where it stands.'
      );
    }
    /* What the chain holds beyond the company's records is judged by the raise checks over these, before anything is built. */
    if (made.kind === 'payroll' && made.raising === undefined) {
      throw new NotMadeOnThisDevice(
        "This device did not read what the company's records account for on the chain, so it will " +
          'not raise this run. Reload the page and raise it again.'
      );
    }
  }
  return { made, ledger };
}

/** A vault's secret run, made again from what this device holds. */
function secretRunMadeAgain(deps: MadeHereDeps, made: SecretRunMadeHere, ledger: AccountLedgerView): MadeAgain {
  if (deps.secretRun === undefined) {
    throw new NotMadeOnThisDevice(
      "This page cannot make a vault's secret run again, so it will not approve one. " +
        'Reload the page to get the current version.'
    );
  }
  const secretRun = secretRunOf(deps.secretRun, {
    vault: made.vault.toLowerCase() as Hex,
    secret: made.secret.toLowerCase() as Hex,
    readers: readersOnTheChain(ledger, made.readers),
    ...(made.previous === undefined ? {} : { previous: made.previous.toLowerCase() })
  });
  const root = secretRun.root;
  const payees = secretRun.payees;
  const window = { opensAt: digits('window', made.opensAt), closesAt: digits('window', made.closesAt) };
  return { root, payees, window, required: 0n };
}

/** A one-off payment, made again from its record and checked unpaid by the person's own wallet. */
function oneOffMadeAgain(
  deps: MadeHereDeps,
  made: OneOffMadeHere,
  opened: { readonly salt?: string; readonly vouched?: VouchedHere },
  when: 'approve' | 'raise'
): MadeAgain {
  if (deps.vaultDetails === undefined || deps.retrySaltOf === undefined) {
    throw new NotMadeOnThisDevice(
      `This page cannot make a one-off payment again, so it will not ${when === 'raise' ? 'raise' : 'approve'} one. ` +
        'Reload the page to get the current version.'
    );
  }
  let built: ReturnType<typeof buildOneOffRun>;
  let secrets: ReturnType<typeof oneOffSecretsOf>;
  try {
    secrets = oneOffSecretsOf(made.seed as Hex);
    built = buildOneOffRun(made.facts, secrets, deps.vaultDetails, made.asset);
  } catch (e) {
    throw new NotMadeOnThisDevice(
      `This one-off payment's record cannot be made into a payment (${messageOf(e)}). ${DO_NOT}`
    );
  }
  /* Its salt is a first payment's, made from the record's own seed: never a leg's retry, which the chain charges nothing. */
  if (opened.salt === undefined || !same(oneOffSaltOf(secrets, deps.retrySaltOf), opened.salt)) {
    throw new NotMadeOnThisDevice(
      `This proposal's salt was not made from its one-off payment's record, so the chain would not charge it as ` +
        `that payment. ${DO_NOT}`
    );
  }
  if (when === 'approve') {
    const read = made.wallet;
    const entry = oneOffEntryOf(secrets, (nonce) => fromHex(paidOnceOfNonce(toHex(nonce))));
    if (read === undefined || !read.asked.some((e) => e.toLowerCase() === entry)) {
      throw new NotMadeOnThisDevice(
        'Your wallet did not read whether this one-off payment was already paid, so this device will not ' +
          'approve it. Reload the page and try again.'
      );
    }
    if (read.held.some((e) => e.toLowerCase() === entry)) {
      throw new NotMadeOnThisDevice(
        `This one-off payment is already recorded as paid, so it would be refused when paid. ${DO_NOT}`
      );
    }
  }
  const root = built.tree.root;
  const payees = built.tree.payees;
  const window = { opensAt: digits('window', made.opensAt), closesAt: digits('window', made.closesAt) };
  const required = digits('approvals required', made.required);
  return { root, payees, window, required };
}

/** Every epoch's pay key held here, each against its own commitment on the chain; the run's payments under the newest. */
function payKeysChecked(
  deps: MadeHereDeps,
  made: RunMadeHere,
  ledger: AccountLedgerView
): { readonly leg: Hex; readonly payments: Hex; readonly every: readonly Hex[] } {
  const payKeyCommitmentOf = deps.payKeyCommitmentOf;
  if (payKeyCommitmentOf === undefined) {
    throw new NotMadeOnThisDevice(
      "This page cannot read the company's pay-record key off the chain, so it will not " +
        'approve a payroll run. Reload the page to get the current version.'
    );
  }
  const seen = new Map<number, Hex>();
  const checked = (at: number): Hex => {
    const held = seen.get(at);
    if (held !== undefined) return held;
    try {
      const key = payKeyCheckedAt(ledger, { payKeyCommitmentOf }, at, payKeyMadeWith(made, at));
      seen.set(at, key);
      return key;
    } catch (e) {
      if (!(e instanceof PayKeyNotOnTheChain)) throw e;
      throw new NotMadeOnThisDevice(
        `This run was made with a pay key that the chain does not hold, so its payments would not be recorded as the ` +
          `chain records them. ${DO_NOT}`,
        { cause: e }
      );
    }
  };
  const epoch = paymentsEpochOf(made);
  const keys = { leg: checked(made.identity.payKeyEpoch), payments: checked(epoch) };
  const newest = Number(ledger.payKeyEpochs.size()) - 1;
  if (epoch !== newest) throw new RunNotUnderTheNewestKey();
  return { ...keys, every: Array.from({ length: newest + 1 }, (_, e) => checked(e)) };
}

/** Whether a run's payment is already recorded, as the person's own wallet read its entries here and in the account this one replaces. */
function paidOnceAsTheWalletRead(
  ledger: AccountLedgerView,
  made: RunMadeHere,
  when: 'approve' | 'raise'
): (nonce: Hex) => boolean {
  // The proof binds only the open proposals, so a served state could say nobody was paid;
  // that is read by the person's own wallet instead.
  const read = made.wallet;
  if (read === undefined) {
    throw new NotMadeOnThisDevice(
      'Your wallet did not read whether the people on this run were already paid, so this ' +
        `device will not ${when === 'raise' ? 'raise' : 'approve'} it. Reload the page and try again.`
    );
  }
  const onChain = Array.from({ length: Number(ledger.payKeyEpochs.size()) }, (_, e) =>
    toHex(ledger.payKeyEpochs.lookup(BigInt(e)).commitment)
  );
  if (
    read.payKeyCommitments.length !== onChain.length ||
    read.payKeyCommitments.some((c, e) => !same(c, onChain[e]!))
  ) {
    throw new NotMadeOnThisDevice(
      'Your wallet read other pay keys of the company than the chain holds now, so this device cannot say who on ' +
        'this run was already paid. Reload the page and try again.'
    );
  }
  if (!Array.isArray(read.heldBefore)) {
    throw new NotMadeOnThisDevice(
      'Your wallet did not say whether the account this one replaces recorded these payments, so this device cannot ' +
        'say who on this run was already paid. Reload the page and try again.'
    );
  }
  const asked = new Set(read.asked.map((e) => e.toLowerCase()));
  const held = new Set([...read.held, ...read.heldBefore].map((e) => e.toLowerCase()));
  return (nonce: Hex): boolean => {
    const entry = paidOnceOfNonce(nonce).toLowerCase();
    if (!asked.has(entry)) {
      throw new NotMadeOnThisDevice(
        'Your wallet was not asked about every payment on this run, so this device cannot say ' +
          'who on it was already paid. Reload the page and try again.'
      );
    }
    return held.has(entry);
  };
}

/** Refuses a run whose salt was not made as its record says: a first payment, or a retry of the leg built again. */
function refuseASaltNotMadeHere(
  deps: MadeHereDeps,
  made: RunMadeHere,
  opened: { readonly salt?: string; readonly vouched?: VouchedHere },
  built: ReturnType<typeof buildRun>
): void {
  // The account charges a run as its salt was made: a salt naming a leg is charged nothing while that leg's charge
  // stands, so the salt is made again here and a first payment's or retry's that names another leg is refused.
  if (deps.retrySaltOf === undefined) {
    throw new NotMadeOnThisDevice(
      "This page cannot make a run's salt again, so it cannot tell whether the run pays somebody " +
        'again without a charge. Reload the page to get the current version.'
    );
  }
  const vouched = opened.vouched;
  if (vouched === undefined || vouchedRefusal(vouched) !== null) {
    throw new NotMadeOnThisDevice(
      "The company's record of this proposal does not say how its salt was made, so this " +
        'device cannot tell whether it pays somebody again without a charge. It was raised before this version: withdraw ' +
        'it and raise it again.'
    );
  }
  // The approved salt is made from the head the run was raised over, so it is vouched for only over a head this
  // device checked itself.
  if (vouched.checkedHere !== true) {
    throw new NotMadeOnThisDevice(
      "This run was raised over the company's records as they stood at a point this device has " +
        "not checked itself, so it will not approve it. Reload the page so this device reads the company's records, then " +
        'approve it again; if it is still refused, this device began checking the records after that point: check them ' +
        'from the first and approve it again.'
    );
  }
  const fresh = vouchedFreshOf(vouched.head as Hex, vouched.r as Hex);
  const leg = made.retry === undefined ? NO_LEG() : fromHex(built.tree.root);
  if (opened.salt === undefined || !same(toHex(deps.retrySaltOf(leg, fromHex(fresh))), opened.salt)) {
    throw new NotMadeOnThisDevice(
      made.retry === undefined
        ? "This proposal's salt says it pays a leg's people again, while the company's record says it is a first payment, " +
            `so the chain would charge it nothing against that leg's charge. ${DO_NOT}`
        : "This retry's salt was not made over the leg it pays again, so the chain would charge it as some other leg's " +
            `retry. ${DO_NOT}`
    );
  }
}

/** A payroll run, or a retry of one of its legs, made again and checked against who is already paid. */
function payrollMadeAgain(
  deps: MadeHereDeps,
  made: RunMadeHere,
  opened: { readonly salt?: string; readonly vouched?: VouchedHere },
  ledger: AccountLedgerView,
  when: 'approve' | 'raise'
): MadeAgain {
  const keys = payKeysChecked(deps, made, ledger);
  const paidOnce = paidOnceAsTheWalletRead(ledger, made, when);
  if (deps.vaultDetails === undefined) {
    throw new NotMadeOnThisDevice(
      'This page cannot rebuild a payroll run, so it will not approve one. Reload the page ' +
        'to get the current version.'
    );
  }
  const built = buildRun(
    made.identity,
    [...made.facts],
    deps.vaultDetails,
    { key: keys.leg, records: [...made.records] },
    made.asset
  );
  const positions = made.retry ?? made.facts.map((_, i) => i);
  if (
    made.retry !== undefined &&
    (made.retry.length === 0 ||
      made.retry.some((i) => !Number.isInteger(i) || i < 0 || i >= built.tree.leaves.length) ||
      new Set(made.retry).size !== made.retry.length)
  ) {
    throw new NotMadeOnThisDevice(`This retry names people who are not on the run it retries. ${DO_NOT}`);
  }
  /* A retry is raised over a tree of its own, of only the people it names. */
  const raised =
    made.retry === undefined
      ? built
      : buildRetryRun(built, [...made.retry], {
          payKeyEpoch: paymentsEpochOf(made),
          key: keys.payments,
          detailsOf: deps.vaultDetails
        });
  refuseASaltNotMadeHere(deps, made, opened, built);
  const root = raised.tree.root;
  const payees = raised.tree.payees;
  const paidUnderAnyKey = (record: PayRecord): boolean =>
    keys.every.some((key) => paidOnce(payRecordNonceOf(key, record)));
  for (const i of positions) {
    const record = made.records[i]!;
    if (paidUnderAnyKey(record)) {
      throw new NotMadeOnThisDevice(
        `This run pays somebody already recorded as paid for ${record.month}, so it would ` +
          `be refused when paid. ${DO_NOT}`
      );
    }
    if (record.occurrence > 0 && !paidUnderAnyKey({ ...record, occurrence: record.occurrence - 1 })) {
      throw new NotMadeOnThisDevice(
        `This run pays an extra payment for ${record.month} to somebody whose payment ` +
          `before it has not been made, so it would pay them twice for one month. ${DO_NOT}`
      );
    }
  }
  const window = { opensAt: digits('window', made.opensAt), closesAt: digits('window', made.closesAt) };
  const required = digits('approvals required', made.required);
  return { root, payees, window, required };
}

/**
 * Refuses unless `made` is a run or a vault's secret run this device made
 * again, whose payload is `digest`, and the chain holds `chainId` open.
 */
export function refuseWhatThisDeviceDidNotMake(
  deps: MadeHereDeps,
  opened: {
    readonly chainId: string;
    readonly digest: string;
    readonly vault?: string;
    readonly salt?: string;
    /** For a payroll run: the records head its raiser checked and the random value the salt's fresh half is made from. */
    readonly vouched?: VouchedHere;
    readonly made?: MadeHere;
  },
  ledger: AccountLedgerView | null,
  /** An approval is of a proposal the chain holds open; a raise is of one it does not hold yet. */
  when: 'approve' | 'raise' = 'approve'
): void {
  const { made, ledger: read } = madeToCheck(opened, ledger, when);
  const { root, payees, window, required } =
    made.kind === 'vault-secret'
      ? secretRunMadeAgain(deps, made, read)
      : made.kind === 'transfer'
        ? oneOffMadeAgain(deps, made, opened, when)
        : payrollMadeAgain(deps, made, opened, read, when);
  const payload = toHex(deps.runPayload(fromHex(root), payees, window.opensAt, window.closesAt, required));
  if (!same(payload, opened.digest)) {
    throw new NotMadeOnThisDevice(
      "What this proposal pays is not what this device rebuilt from the company's records: " +
        `other people, other amounts, another month or another window. ${DO_NOT}`
    );
  }
}
