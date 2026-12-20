/** What a raise from this device writes down, proves and files: its proposal and run signed by this seat, entered and anchored. */
import { type AssetId, assetIdBytes, sumChangeAmount } from '../../../src/core/assets.js';
import { type KeysHeld, sealingWith } from '../../../src/core/company-key.js';
import { type Hex, randomBytes } from '../../../src/core/crypto.js';
import { DEVICE_RAISE_VERSION, type PaymentChecked, paymentsOnTheWire } from '../../../src/core/device-raise.js';
import {
  batchDigestOf,
  paysCommitmentOf,
  raiseByOf,
  sealPayrollProposal,
  signProposalFiling
} from '../../../src/core/proposal-filing.js';
import { signRunFiling } from '../../../src/core/run-filing.js';
import { formOfLeg, sealedRunOf } from '../../../src/core/run-legs.js';
import type { Employee, PayrollRun, RunLeg, ShieldedEntry } from '../../../src/core/types.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { proposalEntry } from '../../../src/midnight/record-manifest.js';
import { vouchedFreshOf } from '../../../src/midnight/record-tree.js';
import type { OpenedRound, RaiseRunOrder } from './governed-call-builder.js';
import { builtOnTheChainNow, type RoundOnThePage, theRoundAsked } from './governed-call-on-device.js';
import { handedOver } from './hand-over.js';
import { DIGITS, hex, LegNotRaisedHere, type LegRaiseDoors } from './leg-raise-doors.js';
import type { Filed } from './record-entered-here.js';
import type { RunMadeHere, VouchedHere } from './what-this-device-made.js';

const bytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));
const ENTRY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
const entryId = (): string => `ent_${Array.from(randomBytes(10), (b) => ENTRY_ALPHABET[b & 63]).join('')}`;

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
    raiseBy: raiseByOf(createdAt, 'run')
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
  const { account, tx } = await builtOnTheChainNow(doors, opened, order);
  doors.progress?.('sending');
  const filed: readonly Filed[] = [{ store: 'run', run: runFiling }, proposalEntry(accountId, proposal)];
  let round: RoundOnThePage;
  try {
    const file = service.file!;
    round = theRoundAsked(
      await handedOver(doors.handOver, {
        tx,
        call: { kind: 'account-call', contract: account, circuit: order.circuit },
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
