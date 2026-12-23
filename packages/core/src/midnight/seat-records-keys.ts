/** Which records-key statements count for a seat of a company's directory, and which seats none counts for. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { recordsKeySignedBy, type RecordsKeyStatement } from 'midnight-identity/profile/records-key';

import type { CommitteeKey, Directory, DirectorySeat } from './seat-directory.js';

/** The statements that count for one seat: verifying under the wallet key its entry proved, the roster's or its retirement's. */
export const statementsCountedFor = (
  seat: DirectorySeat,
  label: CompanyLabel,
  account: AccountAddress,
  attested: readonly { readonly committeeKey: CommitteeKey; readonly statement: RecordsKeyStatement }[]
): readonly RecordsKeyStatement[] => {
  const key = seat.committeeKey;
  if (key === undefined) return [];
  const held =
    seat.retired === null
      ? attested.map((a) => a.statement)
      : seat.retiredStatement === undefined
        ? []
        : [seat.retiredStatement];
  return held.filter(
    (st) => String(st.seat).toLowerCase() === seat.seat && recordsKeySignedBy(label, account, key, st)
  );
};

/**
 * The seats whose wrapping key is not the records key a counted statement names, or for which none counts; their filings
 * are not believed. A retired seat counts only the statement its retirement carries, so its boundary outlives the roster.
 */
export const seatsWithAnotherRecordsKey = (
  dir: Directory,
  label: CompanyLabel,
  account: AccountAddress,
  attested: readonly { readonly committeeKey: CommitteeKey; readonly statement: RecordsKeyStatement }[]
): ReadonlySet<string> => {
  const refused = new Set<string>();
  for (const seat of dir.seats) {
    const counted = statementsCountedFor(seat, label, account, attested);
    if (counted.length === 0 || counted.some((a) => String(a.recordsKey).toLowerCase() !== seat.wrappingKey)) {
      refused.add(seat.seat);
    }
  }
  return refused;
};
