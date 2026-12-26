/** Who filed the company's roster, judged, and which of its entries' records-key statements this device counts. */

import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import {
  believedSigners,
  type DirectoryWitness,
  foundingRosterRefusal,
  ROSTER_ID,
  type RosterWitnesses
} from 'vaults-core/core/roster-record.js';
import type { Account, Signer } from 'vaults-core/core/types.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import { type SealedCompanyRecord, verifiedCompanyFiler } from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey, type DirectorySeat } from 'vaults-core/midnight/seat-directory.js';
import { seatsWithAnotherRecordsKey } from 'vaults-core/midnight/seat-records-keys.js';

import { foundingRecordRefusalHere } from './founding-seat-here.js';
import type { FilingRefusal } from './record-refused-here.js';
import { attestedIn, type DirectoryHere, type directoryHere, judgeIn, newerNamedRefusal } from './vault-page-doors.js';

/** The seats this device believes whose entry it opened: only those carry a wallet key to witness a roster entry with. */
export const provedSeatsOf = (seats: readonly DirectorySeat[]): DirectoryWitness[] =>
  seats.flatMap((x) =>
    x.committeeKey === undefined
      ? []
      : [
          {
            seat: x.seat,
            signingKey: x.signingKey,
            committeeKey: x.committeeKey,
            retired: x.retired !== null,
            role: x.role,
            person: x.person,
            ...(x.rights === undefined ? {} : { rights: x.rights })
          }
        ]
  );

/** The seats retired as the directory stood at the newest version the anchor holds; a retirement not yet anchored retires none. */
const retiredAsAnchored = (read: {
  readonly records: { readonly directory: ReadonlyMap<number, unknown> };
  readonly at: DirectoryHere['at'];
}): string[] => {
  const newest = Math.max(0, ...read.records.directory.keys());
  if (newest === 0) return [];
  return (read.at(newest)?.dir.seats ?? []).filter((x) => x.retired !== null).map((x) => x.seat.toLowerCase());
};

/**
 * Why this device does not believe a company's first roster, or null: believed as the first state is, while no newer
 * version is named, and on the founding signer's own device before the first anchor too.
 */
const firstRosterRefusal = (
  here: Awaited<ReturnType<typeof directoryHere>>,
  roster: SealedCompanyRecord,
  accountId: string,
  own: { readonly signingPublicKey: string } | null
): FilingRefusal | null => {
  /* A founding record's own reasons carry no code, but for a read that stopped before the founding. */
  const named = (says: string | null): FilingRefusal | null =>
    says === null ? null : { code: here.records.stopped === null ? 'other' : 'past-a-stop', says };
  const filer = verifiedCompanyFiler(roster);
  const read = { ...companyRecordEntry(roster), version: roster.version };
  const nothingAnchored = here.records.reached.seq < 0 && here.records.stopped === null;
  if (nothingAnchored && filer !== null && own !== null && filer.toLowerCase() === own.signingPublicKey.toLowerCase()) {
    return named(foundingRosterRefusal(roster, accountId, own.signingPublicKey)) ?? newerNamedRefusal(here, read);
  }
  return (
    named(foundingRecordRefusalHere(here, roster, (key) => foundingRosterRefusal(roster, accountId, key))) ??
    newerNamedRefusal(here, read)
  );
};

/** The directory as read to judge the roster, with the chain's holders and the records it anchored. */
type RosterDirectoryRead = Awaited<ReturnType<typeof directoryHere>>;

/**
 * The roster's entries held to their witnesses, the directory with the statements of those believed, and why its filer
 * is not believed, or null; trusts only `read`, made from the chain and the directory, and this device's own key.
 */
export function rosterFilerJudged(
  opened: Pick<Account, 'signers'>,
  read: RosterDirectoryRead,
  roster: SealedCompanyRecord,
  d: {
    readonly accountId: string;
    readonly label: CompanyLabel;
    readonly account: AccountAddress;
    readonly own?: { readonly signerId?: string | null; readonly signingPublicKey: string } | null;
  }
): {
  readonly witnesses: RosterWitnesses;
  readonly believed: Signer[];
  readonly refused: ReturnType<typeof believedSigners>['refused'];
  readonly attesting: Signer[];
  readonly here: RosterDirectoryRead & { readonly another: ReadonlySet<string> };
  readonly why: FilingRefusal | null;
} {
  const witnesses: RosterWitnesses = {
    accountId: d.accountId,
    label: d.label,
    account: d.account,
    seatsOnTheChain: read.holders.seats,
    directory: provedSeatsOf(read.dir.seats),
    own: d.own ?? null,
    retired: retiredAsAnchored(read)
  };
  const { believed, refused, attesting } = believedSigners(opened.signers, witnesses);
  const here = {
    ...read,
    another: seatsWithAnotherRecordsKey(read.dir, d.label, read.holders.account, attestedIn({ signers: attesting }))
  };
  const why =
    roster.version === 1
      ? firstRosterRefusal(here, roster, d.accountId, d.own ?? null)
      : judgeIn(here).refusal(
          verifiedCompanyFiler(roster),
          'roster',
          companyRecordKey('roster', ROSTER_ID),
          companyRecordEntry(roster),
          true,
          roster.keyEpoch
        );
  return { witnesses, believed, refused, attesting, here, why };
}
