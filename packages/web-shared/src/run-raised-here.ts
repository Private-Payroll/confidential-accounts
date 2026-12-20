/**
 * One leg of a payroll run, raised on the signer's own device: read from records it believes, built, checked against
 * the vault, written, signed and proved here; the service files and relays it, given no key and no payment's terms.
 */
import { type AssetId, type AssetRegistry, assets as theAssets, type LedgerForm } from '../../../src/core/assets.js';
import type { KeysHeld } from '../../../src/core/company-key.js';
import { type Hex, signingPublicKeyOf } from '../../../src/core/crypto.js';
import { type PaymentChecked, paymentChecked } from '../../../src/core/device-raise.js';
import { assetOfLeg, legChoiceOf, legEmployees, legOf, payRecordsOf, runIdForLeg } from '../../../src/core/run-legs.js';
import { receiptsOf, refuseARunNoVaultCanPay, refuseMaterialThatIsNotThisLeg } from '../../../src/core/run-raising.js';
import type { PayrollRun, RunLeg } from '../../../src/core/types.js';
import { refuseWhatTheVaultCannotPay } from '../../../src/core/vault-holdings.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { vouchedRefusal } from '../../../src/midnight/record-tree.js';
import { NO_LEG } from '../../../src/midnight/spending-policy-record.js';
import type { RoundOnThePage } from './governed-call-on-device.js';
import { DIGITS, hex, LegNotRaisedHere, type LegRaiseDoors } from './leg-raise-doors.js';
import { payableFactsHere } from './payees-here.js';
import {
  type ReadForTheRound,
  refuseWhatNoRoundMay,
  RoundRefusedHere,
  type RoundToCheck
} from './raise-checks-here.js';
import { writtenProvedAndFiled } from './raise-written-here.js';
import {
  checkedAgainstTheRecordsAndTheWallet,
  type CompanyRecordsHere,
  keptRunHere,
  payKeyAt,
  payKeysHere,
  proposalsListedHere
} from './run-rebuilt-here.js';
import { type PolicyForARun, policyForARunHere } from './spending-policy-read-here.js';
import type { RunMadeHere, VouchedHere } from './what-this-device-made.js';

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

/** The pay keys held here by the chain's epoch, every epoch whose key this device holds. */
export const payKeysByEpoch = (payKeys: readonly (Hex | null)[]): ReadonlyMap<number, Hex> =>
  new Map(payKeys.flatMap((key, epoch) => (key === null ? [] : [[epoch, key] as const])));

/** The run's proposal made here and checked against the company's records and the wallet, then by every raise check. */
export const madeAndCheckedHere = async (
  doors: LegRaiseDoors,
  key: KeysHeld,
  round: {
    readonly run: PayrollRun;
    readonly leg: RunLeg;
    readonly vault: Hex;
    readonly payKeys: readonly (Hex | null)[];
  },
  asked: Omit<Asked, 'kind' | 'payKeys'>,
  read: ReadForTheRound
): Promise<RunMadeHere> => {
  const { payKeys, ...checked } = round;
  const made = await checkedAgainstTheRecordsAndTheWallet(
    doors.records,
    doors.accountId,
    round.run,
    key,
    { kind: 'payroll', payKeys, ...asked },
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

  const state = await payKeysHere(records, accountId, key);
  const asset = assetOfLeg(leg) as AssetId;
  const { payKeys } = state;
  const identity = { accountId, runId: runIdForLeg(run, leg), payKeyEpoch: payKeys.length - 1 };
  const payKey = payKeyAt(payKeys, identity.payKeyEpoch);
  const payRecords = payRecordsOf(run, paid);
  const built = raised(() =>
    doors.runs.buildRun(identity, [...facts], doors.runs.detailsOf, { key: payKey, records: payRecords }, asset)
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
    { run, leg, vault, payKeys },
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
        payKeysByEpoch(payKeys),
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
          payKeyEpoch: identity.payKeyEpoch,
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
