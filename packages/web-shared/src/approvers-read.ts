/*
 * Who may approve each vault's runs, from the seats the chain holds and each seat's rights as its directory entry holds
 * them: the one count the wallet's doors and the page's both make.
 */
import type { Hex } from '../../../src/core/crypto.js';
import { NO_VAULT_COUNTED } from '../../../src/core/seat-rights.js';
import {
  type ApproverRoster,
  approverRosterFrom,
  type SeatRights,
  type SeatThresholdChange
} from '../../../src/core/vault-approvers.js';

/** A seat of the directory this device believes, as far as the count reads it. */
interface DirectorySeatRead {
  readonly seat: string;
  readonly retired: unknown;
  readonly rights?: SeatRights | undefined;
}

/** Each seat's rights as the directory this device believes holds them, by its leaf. */
export const rightsBelievedIn = (seats: readonly DirectorySeatRead[]): ReadonlyMap<string, SeatRights> =>
  new Map(
    seats.filter((x) => x.retired === null && x.rights !== undefined).map((x) => [x.seat.toLowerCase(), x.rights!])
  );

/** The seats the chain holds and the roster names as active, by their leaves. */
export const activeSeatsOnTheChain = (
  signers: readonly { status: string; leafCommitment: string | null }[],
  held: readonly string[]
): string[] => {
  const onTheChain = new Set(held.map((x) => x.toLowerCase()));
  return signers
    .filter((x) => x.status === 'active' && x.leafCommitment !== null && onTheChain.has(x.leafCommitment.toLowerCase()))
    .map((x) => x.leafCommitment!);
};

/**
 * The change a seat invited with a threshold makes, as `seatThresholdRefusal` counts it: the rights the invited seat is
 * given and the approvals the company needs once it is taken.
 */
export const seatAndThreshold = (rights: SeatRights, threshold: number): SeatThresholdChange => ({
  kind: 'seatAndThreshold',
  rights,
  threshold
});

/** The signers removed or replaced since the open run they outran most was raised, and one run open on the chain. */
interface OutrunRead {
  readonly removals: number;
  readonly run: string | null;
  readonly open?: string | null;
}

/**
 * Each seat the chain holds with the rights its directory entry was believed with, a seat with none counted on no vault
 * and named unread; `outrun` and `removal` add the approvals the runs open on the chain still need.
 */
export const approversFrom = (reads: {
  readonly held: {
    readonly seats: readonly string[];
    readonly approvals: number;
    readonly vaultThresholds: readonly { readonly vault: string; readonly threshold: number }[];
    readonly adoptedVaults: readonly string[];
  };
  readonly companyWide: string;
  readonly rights: ReadonlyMap<string, SeatRights>;
  readonly outrun?: OutrunRead;
  readonly removal?: boolean;
}): ApproverRoster => {
  const { held, companyWide: wide, rights: rightsOf } = reads;
  const outrun: OutrunRead = reads.outrun ?? { removals: 0, run: null };
  const since = outrun.removals;
  const counting = reads.removal === true && (outrun.open ?? null) !== null;
  const seated = held.seats.map((leaf) => ({ leaf, rights: rightsOf.get(leaf.toLowerCase()) ?? NO_VAULT_COUNTED }));
  return approverRosterFrom({
    threshold: held.approvals,
    vaultThresholds: held.vaultThresholds,
    seated,
    unread: seated.filter((x) => x.rights === NO_VAULT_COUNTED).map((x) => x.leaf),
    adoptedVaults: held.adoptedVaults,
    companyWide: wide,
    ...(since > 0 || counting
      ? {
          removals: since,
          openRuns: new Set([...held.adoptedVaults, wide].map((v) => v.toLowerCase() as Hex)),
          ...(outrun.run === null ? {} : { outrunBy: outrun.run }),
          ...(counting && since === 0 ? { openRun: outrun.open! } : {})
        }
      : {})
  });
};
