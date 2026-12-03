/**
 * One leg of a payroll run, raised on the signer's own device: read from records it believes, built, checked against
 * the vault, written, signed and proved here; the service files and relays it, given no key and no payment's terms.
 */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import {
  type AssetId,
  assetIdBytes,
  type AssetRegistry,
  assets as theAssets,
  type LedgerForm,
  sumChangeAmount
} from '../../../src/core/assets.js';
import { type KeysHeld, sealingWith } from '../../../src/core/company-key.js';
import { type Hex, randomBytes, signingPublicKeyOf } from '../../../src/core/crypto.js';
import {
  DEVICE_RAISE_VERSION,
  type PaymentChecked,
  paymentChecked,
  paymentsOnTheWire
} from '../../../src/core/device-raise.js';
import {
  batchDigestOf,
  paysCommitmentOf,
  raiseByOf,
  sealPayrollProposal,
  signProposalFiling
} from '../../../src/core/proposal-filing.js';
import { signRunFiling } from '../../../src/core/run-filing.js';
import {
  assetOfLeg,
  formOfLeg,
  legChoiceOf,
  legEmployees,
  legOf,
  payRecordsOf,
  runIdForLeg,
  sealedRunOf
} from '../../../src/core/run-legs.js';
import { receiptsOf, refuseARunNoVaultCanPay, refuseMaterialThatIsNotThisLeg } from '../../../src/core/run-raising.js';
import type { Employee, PayrollRun, RunLeg, SealedProposal, ShieldedEntry } from '../../../src/core/types.js';
import { refuseWhatTheVaultCannotPay } from '../../../src/core/vault-holdings.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import type { buildRetryRun, buildRun, DetailsOfKind, rootOfPayments } from '../../../src/midnight/payout-tree.js';
import { proposalEntry } from '../../../src/midnight/record-manifest.js';
import { vouchedFreshOf, vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { currentPayoutSeed } from '../../../src/midnight/run-keys.js';
import { NO_LEG } from '../../../src/midnight/spending-policy-record.js';
import type { OpenedRound, RaiseRunOrder } from './governed-call-builder.js';
import { type RoundOnThePage, theRoundAsked } from './governed-call-on-device.js';
import { handedOver } from './hand-over.js';
import { payableFactsHere } from './payees-here.js';
import type { RaiseDoors } from './payroll-run-on-device.js';
import {
  type ReadForTheRound,
  refuseWhatNoRoundMay,
  RoundRefusedHere,
  type RoundToCheck
} from './raise-checks-here.js';
import type { Filed, RecordsEntered } from './record-entered-here.js';
import {
  checkedAgainstTheRecordsAndTheWallet,
  type CompanyRecordsHere,
  keptRunHere,
  proposalsListedHere,
  signedStateHere
} from './run-rebuilt-here.js';
import { type PolicyForARun, policyForARunHere } from './spending-policy-read-here.js';
import type { RunMadeHere, VouchedHere } from './what-this-device-made.js';

/** Why this device did not raise a leg. Nothing was written down, built or sent. */
export class LegNotRaisedHere extends Error {
  constructor(why: string) {
    super(`${why.replace(/\.?\s*$/u, '.')} Nothing was written down or sent, and no fee was spent.`);
    this.name = 'LegNotRaisedHere';
  }
}

/** The contract's own functions a run's identity is made with, and the leaf details a payee's leaf is made with. */
interface RunIdentityDeps {
  readonly detailsOf: DetailsOfKind;
  /**
   * The payout tree a run is raised over, built with the contract's own circuits (`payout-tree.ts`): handed in by whoever
   * holds them, because the page itself loads no contract.
   */
  readonly buildRun: typeof buildRun;
  readonly buildRetryRun: typeof buildRetryRun;
  readonly rootOfPayments: typeof rootOfPayments;
  readonly runPayload: (
    root: Uint8Array,
    payees: bigint,
    opensAt: bigint,
    closesAt: bigint,
    required: bigint
  ) => Uint8Array;
  readonly proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => Uint8Array;
  /** A run's salt: the leg it pays again (none for a leg of the run) and its fresh half (`vouchedFreshOf`). */
  readonly retrySaltOf: (legRoot: Uint8Array, fresh: Uint8Array) => Uint8Array;
  readonly noVault: () => Uint8Array;
}

export interface LegRaiseDoors extends RaiseDoors {
  readonly records: CompanyRecordsHere & { readonly proposals: () => Promise<readonly SealedProposal[]> };
  /**
   * This device's seat in the directory, the key epoch a bare key seals at, and a random value and proposal name; the
   * random value and the head checked last make the fresh half of the salt, `retrySaltOf(leg, fresh)` (`vouchedFreshOf`).
   */
  readonly filing: {
    readonly seat: string;
    readonly keyEpoch: number;
    readonly salt: () => string;
    readonly newId: () => string;
  };
  /** The company's account and label, which each payslip's receipt names. */
  readonly company: { readonly account: string | null; readonly label: CompanyLabel | null };
  readonly runs: RunIdentityDeps;
  readonly now?: () => Date;
  /**
   * The one filing call, bound to this company and seat, and the anchor this
   * device moves on once a run is raised: at most one anchor per run raised.
   */
  readonly recorded: { readonly entered: RecordsEntered; readonly anchor: () => Promise<unknown> };
}

const DIGITS = /^[0-9]+$/u;
const hex = (b: Uint8Array): Hex => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') as Hex;
const bytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
const ENTRY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
const entryId = (): string => `ent_${Array.from(randomBytes(10), (b) => ENTRY_ALPHABET[b & 63]).join('')}`;

/** What a leg's raise and a retry's both read first: the window in whole seconds, the vault, the clock and the assets. */
export const raiseAsked = (
  doors: LegRaiseDoors,
  input: { readonly vault: string; readonly opensAt: string; readonly closesAt: string }
): {
  readonly registry: AssetRegistry;
  readonly window: { readonly opensAt: bigint; readonly closesAt: bigint };
  readonly vault: Hex;
  readonly now: Date;
} => {
  const registry = doors.assets ?? doors.records.registry ?? theAssets;
  if (!DIGITS.test(input.opensAt) || !DIGITS.test(input.closesAt)) {
    throw new LegNotRaisedHere('a window bound is whole seconds since the Unix epoch');
  }
  if (!doors.service.file)
    throw new LegNotRaisedHere('This page cannot write proposals down. Reload the page to get the current version');
  const window = { opensAt: BigInt(input.opensAt), closesAt: BigInt(input.closesAt) };
  return { registry, window, vault: input.vault.toLowerCase(), now: (doors.now ?? (() => new Date()))() };
};

/** The payments a raise makes, once the vault is read to hold what they pay; refused, saying why, when it does not. */
export const paymentsTheVaultPays = async <K extends 'shielded' | 'unshielded'>(
  doors: Pick<LegRaiseDoors, 'holdings' | 'progress'>,
  registry: AssetRegistry,
  round: { readonly vault: Hex; readonly asset: AssetId; readonly payees: bigint },
  facts: readonly { readonly payee: { readonly kind: K }; readonly token: string; readonly amount: bigint }[]
): Promise<PaymentChecked<K, bigint>[]> => {
  doors.progress?.('checking-the-vault');
  const payments = facts.map((f) => paymentChecked(f));
  await refuseWhatTheVaultCannotPay(
    doors.holdings,
    {
      vault: round.vault,
      asset: registry.require(round.asset),
      total: facts.reduce((a, f) => a + f.amount, 0n),
      payees: round.payees,
      payments: payments.map((p) => ({ payee: { kind: p.kind }, token: p.token, amount: p.amount }))
    },
    ['shielded', 'unshielded']
  );
  return payments;
};

/** Every check, with what refused it said as the refusal. */
export const raised = <T>(make: () => T): T => {
  try {
    return make();
  } catch (e) {
    if (e instanceof LegNotRaisedHere) throw e;
    throw new LegNotRaisedHere(messageOf(e));
  }
};

/** Refused when the run's window and vault are ones no vault can pay at `now` (`refuseARunNoVaultCanPay`). */
export const refuseWhereNoVaultCanPay = (
  doors: Pick<LegRaiseDoors, 'runs'>,
  round: {
    readonly root: Hex;
    readonly vault: Hex;
    readonly window: { readonly opensAt: bigint; readonly closesAt: bigint };
  },
  now: Date
): void =>
  raised(() =>
    refuseARunNoVaultCanPay(
      { root: round.root, vault: round.vault, ...round.window },
      hex(doors.runs.noVault()),
      BigInt(Math.floor(now.getTime() / 1000))
    )
  );

/**
 * The raise checks every raising and approving device runs (`raise-checks-here.ts`) at this device's clock, each refusal
 * said as this raise's; they decide on what this raise already read (`read`), never on a second read.
 */
const checkedHere = async (
  doors: LegRaiseDoors,
  key: KeysHeld,
  round: Omit<RoundToCheck, 'filedBy'>,
  read: ReadForTheRound
): Promise<void> => {
  try {
    await refuseWhatNoRoundMay(
      doors.records,
      doors.accountId,
      key,
      {
        ...round,
        filedBy: signingPublicKeyOf(doors.material.signingSecret as Hex)
      },
      (doors.now ?? (() => new Date()))(),
      read
    );
  } catch (e) {
    if (e instanceof RoundRefusedHere) throw new LegNotRaisedHere(e.message);
    throw e;
  }
};

/** What a payroll raise asks to be made: the run's secrets, identity, payments, window and approvals. */
type Asked = Parameters<typeof checkedAgainstTheRecordsAndTheWallet>[4];

/** The run's proposal made here and checked against the company's records and the wallet, then by every raise check. */
export const madeAndCheckedHere = async (
  doors: LegRaiseDoors,
  key: KeysHeld,
  round: {
    readonly run: PayrollRun;
    readonly leg: RunLeg;
    readonly vault: Hex;
    readonly state: Pick<Asked, 'seeds' | 'payKey'>;
  },
  asked: Omit<Asked, 'kind' | 'seeds' | 'payKey'>,
  read: ReadForTheRound
): Promise<RunMadeHere> => {
  const { state, ...checked } = round;
  const made = await checkedAgainstTheRecordsAndTheWallet(
    doors.records,
    doors.accountId,
    round.run,
    key,
    { kind: 'payroll', seeds: state.seeds, payKey: state.payKey, ...asked },
    read.proposals
  );
  await checkedHere(doors, key, { ...checked, made }, read);
  return made;
};

/**
 * The approvals a round is raised needing under its vault's spending policy for its currency (none with no policy); an
 * unreadable or refusing policy asks none here, and the raise checks refuse it on this same read, returned with it.
 */
export const approvalsItsBandNeeds = async (
  doors: { readonly records: CompanyRecordsHere; readonly accountId: string },
  key: KeysHeld,
  round: { vault: Hex; asset: AssetId; total: bigint; window: { opensAt: bigint; closesAt: bigint } }
): Promise<{ readonly required: string; readonly policy: PolicyForARun }> => {
  const policy = await policyForARunHere(
    { records: doors.records, accountId: doors.accountId, viewingKey: key },
    {
      vault: round.vault,
      asset: round.asset,
      total: round.total,
      ...round.window
    }
  );
  return { required: policy.state === 'set' && policy.required !== null ? policy.required.toString() : '0', policy };
};

/**
 * What this run's salt is made from: the head this device checked last and a random value of its own, each thirty-two bytes
 * and the head one an anchor left; so the identity the approvers approve binds that head (`vouchedFreshOf`).
 */
export const vouchedHere = async (doors: LegRaiseDoors): Promise<VouchedHere> => {
  if (doors.records.checked === undefined) {
    throw new LegNotRaisedHere(
      "This page cannot read which of the company's records this device has checked. Reload the page to get the current version"
    );
  }
  const kept = await doors.records.checked();
  if (kept === null || kept.latest.seq < 0) {
    throw new LegNotRaisedHere(
      "this device has not checked the company's records against the anchor on the chain yet. Reload the page, " +
        "wait for the company's records to be read, and raise it again"
    );
  }
  const vouched = { head: kept.latest.head.toLowerCase() as Hex, r: doors.filing.salt().toLowerCase() as Hex };
  const why = vouchedRefusal(vouched);
  if (why !== null) throw new LegNotRaisedHere(`this device could not make this run's salt: ${why}`);
  return { ...vouched, checkedHere: true };
};

/**
 * Raises one leg of a run from this device, over the vault and window (seconds since the Unix epoch) the person chose;
 * refused, with nothing written down, by any raise check, an unpayable person, the policy, the vault or the chain.
 */
export async function raiseLegHere(
  doors: LegRaiseDoors,
  input: {
    runId: string;
    viewingKey: KeysHeld;
    asset?: string;
    form?: LedgerForm;
    vault: string;
    opensAt: string;
    closesAt: string;
  }
): Promise<RoundOnThePage> {
  const key = input.viewingKey;
  const { records, accountId } = doors;
  const { registry, window, vault, now } = raiseAsked(doors, input);

  const { run } = await keptRunHere(records, accountId, input.runId, key);
  if (run.status !== 'draft' && run.status !== 'proposed') throw new LegNotRaisedHere(`this run is ${run.status}`);
  const leg = raised(() => legOf(run, legChoiceOf(input), registry));
  const paid = legEmployees(run, leg);
  const facts = await payableFactsHere(
    records,
    run,
    paid,
    'Leave this run unraised until their record is put right.',
    'This device will not raise a run it would not pay.'
  );

  const state = await signedStateHere(records, accountId, key);
  const asset = assetOfLeg(leg) as AssetId;
  const identity = { accountId, runId: runIdForLeg(run, leg), epoch: currentPayoutSeed([...state.seeds]).epoch };
  const payRecords = payRecordsOf(run, paid);
  const built = raised(() =>
    doors.runs.buildRun(
      [...state.seeds],
      identity,
      [...facts],
      doors.runs.detailsOf,
      { key: state.payKey as Hex, records: payRecords },
      asset
    )
  );
  const root = built.tree.root;
  const payees = built.tree.payees;
  refuseWhereNoVaultCanPay(doors, { root, vault, window }, now);
  raised(() =>
    refuseMaterialThatIsNotThisLeg(
      run,
      leg,
      paid,
      { run: { root, payees }, leaves: built.tree.leaves, facts, identity },
      doors.runs.rootOfPayments,
      registry
    )
  );

  /* What the raise is decided on is read once: the company's proposals, and the vault's policy for this proposal. */
  const proposals = await proposalsListedHere(records);
  const { required, policy } = await approvalsItsBandNeeds(doors, key, {
    vault,
    asset,
    total: facts.reduce((a, f) => a + f.amount, 0n),
    window
  });
  /* What the proposal's salt is made from: a leg pays nobody again, so its salt names no leg. */
  const vouched = await vouchedHere(doors);
  const made = await madeAndCheckedHere(
    doors,
    key,
    { run, leg, vault, state },
    {
      identity,
      facts,
      records: payRecords,
      asset,
      opensAt: input.opensAt,
      closesAt: input.closesAt,
      required
    },
    { proposals, spendingPolicy: policy }
  );

  const payments = await paymentsTheVaultPays(doors, registry, { vault, asset, payees }, facts);

  return writtenProvedAndFiled(doors, key, {
    run,
    leg,
    entries: paid.map((e) => ({ e, at: now.toISOString() })),
    root,
    payees,
    window,
    vault,
    asset,
    summary: `Payroll ${run.period}, ${paid.length} recipients`,
    payments,
    vouched,
    legRoot: hex(NO_LEG()),
    raisedRun: (proposalId) => ({
      ...run,
      payslips: receiptsOf(
        run,
        [...state.seeds],
        state.payKey as Hex,
        {
          leg,
          leaves: built.tree.leaves,
          closesAt: window.closesAt,
          company: doors.company.account,
          identity,
          records: payRecords
        },
        { company: doors.company.account, label: doors.company.label }
      ),
      payout: {
        ...(run.payout ?? {}),
        [leg]: {
          root,
          payees,
          opensAt: window.opensAt,
          closesAt: window.closesAt,
          vault,
          required: BigInt(made.required),
          leaves: built.tree.leaves,
          facts: [...facts],
          records: payRecords,
          runId: identity.runId,
          epoch: identity.epoch,
          company: doors.company.account
        }
      },
      status: 'proposed',
      proposalIds: { ...run.proposalIds, [leg]: proposalId }
    }),
    made,
    assetBlinding: state.assetBlinding
  });
}

/** What a raise writes down: its run and leg, its people and payments, its window and vault, and what was checked. */
interface RaiseWritten {
  readonly run: PayrollRun;
  readonly leg: RunLeg;
  readonly entries: readonly { readonly e: Employee; readonly at: string }[];
  readonly root: Hex;
  readonly payees: bigint;
  readonly window: { readonly opensAt: bigint; readonly closesAt: bigint };
  readonly vault: Hex;
  readonly asset: AssetId;
  readonly summary: string;
  readonly payments: readonly PaymentChecked<'shielded' | 'unshielded', bigint>[];
  readonly retry?: readonly number[];
  /** What the proposal's salt is made from, and the root of the leg it pays again: none for a leg of the run. */
  readonly vouched: VouchedHere;
  readonly legRoot: Hex;
  readonly raisedRun: (proposalId: string) => PayrollRun;
  /** The proposal as made here, with what it was checked against before anything was written down. */
  readonly made: RunMadeHere;
  readonly assetBlinding: string;
}

/** A raise's proposal written down, sealed under `sealing` and signed by this seat, with what its identity is made from. */
const proposalWrittenHere = (doors: LegRaiseDoors, r: RaiseWritten, sealing: ReturnType<typeof sealingWith>) => {
  const { accountId } = doors;
  const entries: ShieldedEntry[] = r.entries.map(({ e, at }) => ({
    id: entryId(),
    kind: 'payroll',
    asset: e.asset,
    amount: e.amount,
    counterparty: e.name,
    memo: `${r.run.period} salary`,
    at,
    runId: r.run.id,
    recipientId: e.id
  }));
  /* Every run's salt names the leg it pays again, or none, so the id every signer approves says which it is. */
  const salt = hex(doors.runs.retrySaltOf(bytes(r.legRoot), bytes(vouchedFreshOf(r.vouched.head, r.vouched.r))));
  /* What the salt is made from, sealed beside it: the proposal is the one record that holds both. */
  const change = {
    asset: r.asset,
    amount: sumChangeAmount(
      entries.map((e) => e.amount),
      "this run's change"
    ),
    batchDigest: batchDigestOf(entries),
    salt,
    vouched: { head: r.vouched.head, r: r.vouched.r }
  };
  /* The approvals the run was made needing, which its band under its vault's spending policy may require, bound into its identity. */
  const required = r.made.required;
  if (!DIGITS.test(required)) throw new LegNotRaisedHere('the approvals this run needs are not a whole number');
  const digest = hex(
    doors.runs.runPayload(bytes(r.root), r.payees, r.window.opensAt, r.window.closesAt, BigInt(required))
  );
  const chainId = hex(doors.runs.proposalIdOf(bytes(digest), bytes(r.vault), bytes(salt)));
  const createdAt = (doors.now ?? (() => new Date()))().toISOString();
  /* What the proposal pays, committed to under a key the service is not given: the salt and the company's asset blinding. */
  const pays = {
    vault: r.vault,
    asset: r.asset,
    payments: paymentsOnTheWire(r.payments)
  };
  const proposal = signProposalFiling(
    accountId,
    {
      id: doors.filing.newId(),
      digest,
      chainId,
      keyEpoch: sealing.epoch,
      createdAt,
      pays: paysCommitmentOf(pays, salt, r.assetBlinding),
      sealed: sealPayrollProposal({
        accountId,
        viewingKey: sealing.key,
        vault: r.vault,
        summary: r.summary,
        payload: {
          runId: r.run.id,
          form: formOfLeg(r.leg),
          entries,
          ...(r.retry === undefined ? {} : { retry: [...r.retry] }),
          /* The run's own window, beside what its identity is made from with it: read back only as that identity holds it. */
          window: {
            root: r.root,
            payees: String(r.payees),
            opensAt: String(r.window.opensAt),
            closesAt: String(r.window.closesAt)
          }
        },
        change,
        /*
         * The approvals bound into its identity, sealed beside its change; a device reads them from the run's record, written
         * below from the same value.
         */
        required: BigInt(required),
        proposedBy: doors.filing.seat
      })
    },
    doors.material.signingSecret as Hex
  );
  return { proposal, salt, change, digest, chainId, createdAt, required };
};

/**
 * What every raise from this device ends with: the proposal and the run written, sealed and signed by this seat; the raise
 * proved over its run built again and checked against the chain; and the three filed and relayed in one request.
 */
export async function writtenProvedAndFiled(
  doors: LegRaiseDoors,
  key: KeysHeld,
  r: RaiseWritten
): Promise<RoundOnThePage> {
  const { accountId, service } = doors;
  /* The key the run and its proposal are both sealed under: the one in force, refused while sealing is paused. */
  const sealing = sealingWith(key, doors.filing.keyEpoch);
  doors.progress?.('writing-down');
  const { proposal, salt, change, digest, chainId, createdAt, required } = proposalWrittenHere(doors, r, sealing);
  const runFiling = signRunFiling(
    accountId,
    sealedRunOf(r.raisedRun(proposal.id), sealing.key, sealing.epoch),
    doors.material.signingSecret as Hex
  );
  /* The account's own name for the asset, which is what the asset witness answers with. */
  const named = { assetId: assetIdBytes(r.asset) };
  const opened: OpenedRound = {
    chainId,
    digest,
    vault: r.vault,
    salt,
    vouched: r.vouched,
    summary: r.summary,
    half: { assetId: hex(named.assetId), changeAmount: String(change.amount), changeBatchDigest: change.batchDigest },
    made: r.made,
    raiseBy: raiseByOf(createdAt)
  };
  const order: RaiseRunOrder = {
    circuit: 'propose',
    run: {
      root: r.root,
      payees: String(r.payees),
      opensAt: String(r.window.opensAt),
      closesAt: String(r.window.closesAt),
      vault: r.vault,
      required
    },
    half: {
      assetId: opened.half!.assetId,
      assetBlinding: r.assetBlinding,
      proposalSalt: salt,
      changeAmount: opened.half!.changeAmount,
      changeBatchDigest: opened.half!.changeBatchDigest
    },
    proposal: chainId
  };
  doors.progress?.('reading-the-chain');
  const chain = await service.callState(accountId);
  doors.progress?.('building');
  const { tx } = await doors.builder.governedCall({
    account: chain.account,
    material: doors.material,
    chain,
    opened,
    order
  });
  doors.progress?.('sending');
  const filed: readonly Filed[] = [{ store: 'run', run: runFiling }, proposalEntry(accountId, proposal)];
  let round: RoundOnThePage;
  try {
    const file = service.file!;
    round = theRoundAsked(
      await handedOver(doors.handOver, {
        tx,
        call: { kind: 'account-call', contract: chain.account, circuit: order.circuit },
        viaService: () => file(accountId, { proposal, tx, version: DEVICE_RAISE_VERSION, salt, run: runFiling }),
        before: () => file(accountId, { proposal, salt, run: runFiling }),
        after: () => service.standing(proposal.id)
      }),
      proposal.id,
      chainId
    );
  } catch (e) {
    /*
     * Written down and not sent is still written down: a send again reads them from the records, so their filer enters them
     * now; one the service did not keep is refused as not filed, and the raise's own failure is what the person is told.
     */
    await doors.recorded.entered.enter(filed).catch(() => undefined);
    throw e;
  }
  return enteredAndAnchored(doors, round, filed);
}

/**
 * What a raise ends with once the service has it (a one-off's too, `raiseOneOffHere`): its filings entered and anchored
 * from here. Neither undoes the raise the chain holds: a filing not entered or anchored stays so, and the raise says why.
 */
export async function enteredAndAnchored(
  doors: Pick<LegRaiseDoors, 'recorded'>,
  round: RoundOnThePage,
  filed: readonly Filed[]
): Promise<RoundOnThePage> {
  try {
    await doors.recorded.entered.enter(filed);
    await doors.recorded.anchor();
    return { ...round, recordsAnchored: true };
  } catch (e) {
    return { ...round, recordsAnchored: messageOf(e) };
  }
}
