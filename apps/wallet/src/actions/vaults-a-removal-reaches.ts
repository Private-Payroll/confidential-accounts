/** The vaults a signer's removal reaches beyond those the account holds now: a removal that would leave any vault's
 * secret, or the copies its payouts wait on, in the reach of no signer who stays is refused, naming the vault. */
import type { Hex } from '../../../../src/core/crypto.js';
import { admittedSeatsHere } from './approvers-here.js';
import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { leavingBoundariesRead, leavingReadsOf } from './leaving-read-in-the-wallet.js';
import { RemovalRefused } from './remove-signer.js';
import { retiredVaultsOnChain, type SecretAtStake, secretAtStakeHere } from './retired-vaults-here.js';
import { vaultDoorsFor, type VaultDoorsReach } from './vault-doors-here.js';

const lower = (x: string): Hex => String(x).toLowerCase() as Hex;

/** What a judgement of a removal reads: each vault reached, what its secret holds at stake, its readers, who stays and who leaves. */
export interface StrandedSecretReads {
  readonly vaults: readonly Hex[];
  /** What the vault's secret holds at stake, from one read of the vault; null when nothing is. */
  readonly atStake: (vault: Hex) => Promise<SecretAtStake | null>;
  /** The records keys the vault's newest secret record is sealed to; null when the company's records hold none. */
  readonly readersOf: (vault: Hex) => Promise<readonly string[] | null>;
  /** The records keys of the signers who stay. */
  readonly staying: readonly string[];
  /** The records key of the signer this removal takes off; null when it is not known, which is judged as a reader. */
  readonly leaver: string | null;
}

/** The first vault this removal would leave with a secret no signer who stays can open, or with no secret record, or
 * null; a vault with nothing at stake, or whose secret the signer leaving cannot open either, is passed. */
export async function vaultLeftUnopenable(
  reads: StrandedSecretReads
): Promise<{ readonly vault: Hex; readonly stake: SecretAtStake; readonly why: 'no-reader' | 'no-record' } | null> {
  const staying = new Set(reads.staying.map(lower));
  for (const vault of reads.vaults) {
    const stake = await reads.atStake(vault);
    if (stake === null) continue;
    const readers = await reads.readersOf(vault);
    if (readers === null) return { vault, stake, why: 'no-record' };
    const sealedTo = readers.map(lower);
    if (sealedTo.some((k) => staying.has(k))) continue;
    if (reads.leaver === null || sealedTo.includes(lower(reads.leaver))) return { vault, stake, why: 'no-reader' };
  }
  return null;
}

/** The records keys of the signers who stay (the admitted seats but `leaf` and each seat whose own removal is approved)
 * and of the one at `leaf`; a read of who is leaving that fails throws, never taken as nobody leaving. */
const whoStaysAndWhoLeaves = async (
  r: CompanyReach,
  leaf: Hex
): Promise<Pick<StrandedSecretReads, 'staying' | 'leaver'>> => {
  const [roster, admitted, leaving] = await Promise.all([
    r.roster(),
    admittedSeatsHere(r),
    leavingBoundariesRead(leavingReadsOf(r), r.companyKeys)
  ]);
  const seated = new Set(admitted.map(lower));
  const approvedToLeave = new Set([...leaving.boundaries.keys()].map(lower));
  const staying = roster.signers
    .filter(
      (s) => s.leafCommitment !== null && seated.has(lower(s.leafCommitment)) && lower(s.leafCommitment) !== lower(leaf)
    )
    .filter((s) => !approvedToLeave.has(lower(s.signingPublicKey)))
    .flatMap((s) => (s.vaultKeys?.recordsKey === undefined ? [] : [lower(s.vaultKeys.recordsKey)]));
  const leaver = roster.signers.find((s) => s.leafCommitment !== null && lower(s.leafCommitment) === lower(leaf))
    ?.vaultKeys?.recordsKey;
  return { staying, leaver: leaver === undefined ? null : lower(leaver) };
};

/** Refuses, before anything is sent, a removal that would strand a vault's private money: each vault held or retired
 * that may hold money, or whose secret change is half written, needs its newest secret sealed to a signer who stays. */
export async function refuseAStrandedSecretHere(
  ctx: StepContext,
  r: CompanyReach,
  reach: VaultDoorsReach,
  leaf: Hex
): Promise<void> {
  const doors = vaultDoorsFor(ctx, r, reach);
  const adopted = (await r.holders()).adoptedVaults.map(lower);
  const vaults = [...adopted, ...(await retiredVaultsOnChain(r))];
  const left = await vaultLeftUnopenable({
    vaults,
    atStake: (vault) => secretAtStakeHere(doors, vault, !adopted.includes(vault)),
    readersOf: async (vault) => {
      const rec = await doors.records('nonce-secret').get(vault);
      return rec === null ? null : rec.wrapped.map((w) => String(w.signerId));
    },
    ...(await whoStaysAndWhoLeaves(r, leaf))
  });
  if (left !== null) throw new RemovalRefused(strandedWords(left));
}

const RAISE_AGAIN =
  'The signer who raised it withdraws it; the signer leaving then takes any action in the company, and their wallet ' +
  'gives a copy of the secret to each seat that lacks one; then the removal is raised again.';

/** Why the removal is refused for `left`, with what resolves it, worded for what is at stake. */
function strandedWords(left: NonNullable<Awaited<ReturnType<typeof vaultLeftUnopenable>>>): string {
  if (left.stake === 'deposits') {
    return left.why === 'no-record'
      ? `the vault ${left.vault} takes deposits and the company's records hold no secret of it this wallet can read, so whether a signer ` +
          'who stays could open what is put into it is not known. Reload and press again.'
      : `removing this signer would leave the vault ${left.vault}, which takes deposits, with a secret sealed to no signer who stays: ` +
          'private money put into it once this signer has left could be paid out by no one, and its secret could not be changed, so ' +
          `this removal cannot be carried out as it stands. ${RAISE_AGAIN}`;
  }
  if (left.stake === 'copies') {
    return left.why === 'no-record'
      ? `the vault ${left.vault} has a change of its secret not yet finished on the network, and the company's records hold no secret of it ` +
          'this wallet can read, so whether a signer who stays could finish it is not known. Reload and press again.'
      : `removing this signer would leave the vault ${left.vault} paying nothing out: a change of its secret is not yet finished on the ` +
          'network, so its payouts wait until a signer who reads the new secret writes its copies, and that secret is sealed to no signer ' +
          `who stays, so once this signer has left no one could write them, and this removal cannot be carried out as it stands. ${RAISE_AGAIN}`;
  }
  return left.why === 'no-record'
    ? `the vault ${left.vault} may hold private money and the company's records hold no secret of it this wallet can read, so whether a ` +
        "signer who stays could still open it is not known. Reload and press again; if it stays, pay the vault's private money out first."
    : `removing this signer would leave the private money in the vault ${left.vault} openable by no signer who stays: its secret is ` +
        'sealed to no signer who stays, so once this signer has left no one could change it or pay it out, and this removal cannot ' +
        `be carried out as it stands. ${RAISE_AGAIN}`;
}
