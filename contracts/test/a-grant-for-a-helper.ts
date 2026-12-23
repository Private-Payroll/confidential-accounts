/** A company of four signers with a policy on its payroll vault, the grant its signers make a helper, and the runs the
 * helper raises under it, as the grant's tests and its proof at full size build them. */
import {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  CompactTypeMerkleTreePath,
  StateBoundedMerkleTree
} from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import type { PayoutTree } from 'vaults-core/midnight/payout-tree.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';

import { type GrantPay, type GrantTerms, PayeeKind, pureCircuits } from '../managed/contract/index.js';
import { pureCircuits as vaultCircuits } from '../managed-vault/contract/index.js';
import type { AccountPrivateState, PolicyOpening } from '../src/witnesses.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, TEST_TOKEN_BYTES } from './simulator.js';

export const A = privateStateFor(1);
export const B = privateStateFor(2);
export const C = privateStateFor(3);
export const D = privateStateFor(4);
/* The helper: a key of its own and the company's currency blinding, and none of the company's pay keys. */
export const H: AccountPrivateState = { ...privateStateFor(77), payKeys: {} };
export const HELPER = pureCircuits.helperKeyOf(H.secretKey);
/* The secret the signers make for the grant and hand the helper; the chain holds only its hash. */
export const SECRET = Uint8Array.from({ length: 32 }, (_, i) => (0x5c + i * 7) & 0xff);

export const NOW = 1_800_000_000;
export const DAY = 86_400;
export const PAYROLL = Uint8Array.from({ length: 32 }, (_, i) => (0xa1 + i) & 0xff);
const ZERO = new Uint8Array(32);
/* The largest cap a grant takes, which caps nothing. */
const NO_CAP = (1n << 128n) - 1n;
export const bytes = (seed: number): Uint8Array =>
  Uint8Array.from({ length: 32 }, (_, i) => (seed * 37 + i * 11 + 5) & 0xff);

/* Bands of two approvals up to 1,000 and three above, so a change of who is seated, and a grant, needs three. */
export const POLICY: PolicyOpening = {
  terms: {
    bands: [
      { ceiling: 1_000n, approvals: 2n },
      { ceiling: 5_000n, approvals: 3n },
      { ceiling: 10_000n, approvals: 3n },
      { ceiling: 100_000n, approvals: 3n }
    ],
    periodLimit: 1_500n,
    periodStart: BigInt(NOW - 10 * DAY),
    periodLength: BigInt(30 * DAY)
  },
  blinding: bytes(900)
};

const assetKey = pureCircuits.assetKeyOf(TEST_TOKEN_BYTES, A.assetBlinding);
export const policyKey = pureCircuits.policyKeyOf(PAYROLL, assetKey);

/** An approved payee: who, and the way they are paid. */
export interface Payee {
  kind: PayeeKind;
  recipient: Uint8Array;
}
export const ANA: Payee = { kind: PayeeKind.shielded, recipient: bytes(11) };
export const BO: Payee = { kind: PayeeKind.unshielded, recipient: bytes(12) };
export const CY: Payee = { kind: PayeeKind.shielded, recipient: bytes(13) };

const LEAF = new CompactTypeBytes(32);
const PATH = new CompactTypeMerkleTreePath(10, LEAF);

/** The approved-payee tree as the signers' devices build it, on the ledger's own Merkle tree. */
const approvedTreeOf = (payees: readonly Payee[]) => {
  const leaves = payees.map((p) => pureCircuits.approvedPayeeOf(p.kind, p.recipient));
  const tree = leaves
    .reduce(
      (t, leaf, i) => t.update(BigInt(i), { value: LEAF.toValue(leaf), alignment: LEAF.alignment() }),
      new StateBoundedMerkleTree(10)
    )
    .rehash();
  const root = tree.root();
  if (root === undefined) throw new Error('the approved payees have no root');
  return {
    root: { field: CompactTypeMerkleTreeDigest.fromValue(root.value).field },
    pathOf: (payee: Payee) => {
      const i = payees.indexOf(payee);
      const path = tree.pathForLeaf(BigInt(i), { value: LEAF.toValue(leaves[i]!), alignment: LEAF.alignment() });
      return PATH.fromValue(path.value);
    }
  };
};
const APPROVED = approvedTreeOf([ANA, BO, CY]);

export const TERMS: GrantTerms = {
  vault: PAYROLL,
  asset: TEST_TOKEN_BYTES,
  payees: APPROVED.root,
  cap: NO_CAP,
  deadline: BigInt(20 * DAY),
  notice: 3_600n,
  expiry: BigInt(NOW + 40 * DAY),
  helper: HELPER,
  secretHash: pureCircuits.grantSecretHashOf(SECRET)
};
export const BLINDING = bytes(950);
export const OPENS = BigInt(NOW + 7_200);
export const CLOSES = BigInt(NOW + 10_800);

/** One paid place: the payee, the amount, and the blinding its payment carries. */
export interface Paid {
  payee: Payee;
  amount: bigint;
  seed: number;
  /** Paid another way than approved, for a test that says so. */
  as?: PayeeKind;
}
export const UNUSED: GrantPay = {
  live: false,
  kind: PayeeKind.shielded,
  recipient: ZERO,
  amount: 0n,
  blinding: ZERO,
  approved: { leaf: ZERO, path: Array.from({ length: 10 }, () => ({ sibling: { field: 0n }, goes_left: false })) }
};
export const payOf = (p: Paid): GrantPay => ({
  live: true,
  kind: p.as ?? p.payee.kind,
  recipient: p.payee.recipient,
  amount: p.amount,
  blinding: bytes(p.seed),
  approved: APPROVED.pathOf(p.payee)
});
export const placesOf = (paid: readonly Paid[]): GrantPay[] => [
  ...paid.map(payOf),
  ...Array(4 - paid.length).fill(UNUSED)
];

/** The payment details a vault records for a place, by the way it pays. */
export const detailsOf = (p: Paid): Uint8Array =>
  (p.as ?? p.payee.kind) === PayeeKind.unshielded
    ? vaultCircuits.unshieldedPayoutDetails(p.payee.recipient, TEST_TOKEN_BYTES, p.amount, bytes(p.seed))
    : vaultCircuits.payoutDetails(p.payee.recipient, TEST_TOKEN_BYTES, p.amount, bytes(p.seed));

/** The nonce the account derives for a place under the grant's secret: the helper names none. */
export const nonceOf = (sim: AccountSimulator, p: Paid, period = 0n, secret: Uint8Array = SECRET): Uint8Array =>
  pureCircuits.grantNonceOf(
    secret,
    pureCircuits.grantKeyOf(sim.selfBytes(), HELPER),
    period,
    p.as ?? p.payee.kind,
    p.payee.recipient
  );

/** A grant run's tree as a device builds it, each place's nonce the account's own. */
export const grantTreeOf = (sim: AccountSimulator, paid: readonly Paid[], period = 0n, secret: Uint8Array = SECRET) =>
  payoutTreeOf(
    paid.map((p) => ({ details: toHex(detailsOf(p)), nonce: toHex(nonceOf(sim, p, period, secret)) })),
    paid.map((p) => p.amount)
  );

export interface GrantRun {
  id: Uint8Array;
  tree: PayoutTree;
  salt: Uint8Array;
  fresh: Uint8Array;
  paid: readonly Paid[];
  from: bigint;
  until: bigint;
  secret: Uint8Array;
}

/** The company, its payroll vault adopted and under the policy, at `address` when one is named. */
export const live = async (address?: string) => {
  const sim = (await AccountSimulator.liveAccount([A, B, C, D], 2n, address)).withPlugins();
  sim.at(NOW);
  await sim.adoptVault(PAYROLL, [A, B]);
  const c = change(0n, 701);
  const commitment = pureCircuits.policyCommitmentOf(POLICY);
  const payload = pureCircuits.setPolicyPayload(PAYROLL, assetKey, commitment);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(B).approve(id);
  await sim.as({ ...sim.applying(A, c), policy: POLICY }).setPolicy(PAYROLL, commitment, id);
  return sim;
};

/** Raises the grant of `terms` as A, approved by `approvers` besides A, and carries it as A. */
export const grant = async (sim: AccountSimulator, seed: number, terms = TERMS, approvers = [B, C]) => {
  const c: Change = change(0n, seed);
  const key = pureCircuits.grantKeyOf(sim.selfBytes(), terms.helper);
  const payload = pureCircuits.grantHelperPayload(key, pureCircuits.grantTermsOf(terms, BLINDING));
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const a of approvers) await sim.as(a).approve(id);
  return () => sim.as(sim.applying(A, c)).grantHelper(terms, BLINDING, sim.aDayFromNow(), id);
};

/** What the helper raises a run of `paid` with, under the grant made with three approvals and `removals` removals. */
export interface RaisedAs {
  from?: bigint;
  until?: bigint;
  places?: GrantPay[];
  fresh?: Uint8Array;
  terms?: GrantTerms;
  removals?: bigint;
  /** When the time to raise it ends; the grant's notice before it opens unless named. */
  raiseBy?: bigint;
  /** The grant's secret the helper names; the one the signers made unless named. */
  secret?: Uint8Array;
  /** The approvals the helper claims the grant was made with; the three it was. */
  approvals?: bigint;
  /** The device raising it; the helper unless named. */
  device?: typeof H;
  period?: bigint;
}

/** The arguments `raiseRunByGrant` takes for a run of `paid`, and the run they raise. */
export const grantRunOf = (
  sim: AccountSimulator,
  paid: readonly Paid[],
  seed: number,
  o: RaisedAs = {}
): { args: Parameters<AccountSimulator['raiseRunByGrant']>; run: GrantRun } => {
  const { from = OPENS, until = CLOSES, fresh = bytes(seed + 300), terms = TERMS, removals = 0n, secret = SECRET } = o;
  const tree = grantTreeOf(sim, paid, o.period, secret);
  const salt = pureCircuits.retrySaltOf(NO_LEG(), fresh);
  const id = sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), tree.payees, from, until, 3n), salt, PAYROLL);
  return {
    args: [
      terms,
      BLINDING,
      secret,
      o.approvals ?? 3n,
      removals,
      o.places ?? placesOf(paid),
      { opensAt: from, closesAt: until },
      o.raiseBy ?? from - terms.notice,
      o.period ?? 0n,
      fresh
    ],
    run: { id, tree, salt, fresh, paid, from, until, secret }
  };
};

/** Raises a run of `paid` as the helper, or as `o.device`. */
export const raise = async (
  sim: AccountSimulator,
  paid: readonly Paid[],
  seed: number,
  o: RaisedAs = {}
): Promise<GrantRun> => {
  const { args, run } = grantRunOf(sim, paid, seed, o);
  await sim.as({ ...(o.device ?? H), policy: POLICY }).raiseRunByGrant(...args);
  return run;
};
