/** The records-key statements a company's roster carries: which wallet attested which records key, for which seat. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { RecordsKeyStatement } from 'midnight-identity/profile/records-key';
import type { Account } from 'vaults-core/core/types.js';
import type { CommitteeKey, DirectorySeat } from 'vaults-core/midnight/seat-directory.js';
import { statementsCountedFor } from 'vaults-core/midnight/seat-records-keys.js';

/** One statement with the committee key that signed it and, where it came from a roster, the signer whose entry carries it. */
export interface RecordsKeyAttested {
  readonly committeeKey: CommitteeKey;
  readonly statement: RecordsKeyStatement;
  readonly signer?: { readonly name: string; readonly signingPublicKey: string };
}

/**
 * Every records-key statement the roster this device opened carries, with the committee key that signed it: from the
 * entries whose statements count for their seats where the read names them (`believedSigners`), else from its signers.
 */
export const attestedIn = (
  account: Pick<Account, 'signers'> & { readonly attesting?: readonly Account['signers'][number][] }
): RecordsKeyAttested[] =>
  (account.attesting ?? account.signers).flatMap((s) => {
    const k = s.vaultKeys;
    if (!k || !k.recordsKeyStatement || !k.recordsKeySeat) return [];
    return [
      {
        committeeKey: { tag: k.committeeKey.tag, value: k.committeeKey.value.toLowerCase() },
        statement: {
          recordsKey: k.recordsKey.toLowerCase(),
          seat: k.recordsKeySeat.toLowerCase(),
          signature: k.recordsKeyStatement.toLowerCase()
        },
        signer: { name: s.name, signingPublicKey: s.signingPublicKey }
      }
    ];
  });

/**
 * The records-key statement a retirement carries for its leaving seat, exactly as the seat's own wallet signed it; null
 * for a seat already retired, or where no statement counts for it or one names another key than its entry wraps to.
 */
export const leaversStatementIn = (
  attested: readonly { committeeKey: CommitteeKey; statement: RecordsKeyStatement }[],
  seat: DirectorySeat,
  label: CompanyLabel,
  account: AccountAddress
): RecordsKeyStatement | null => {
  if (seat.retired !== null) return null;
  const counted = statementsCountedFor(seat, label, account, attested);
  if (counted.length === 0 || counted.some((st) => String(st.recordsKey).toLowerCase() !== seat.wrappingKey))
    return null;
  const st = counted[0]!;
  return Object.freeze({ recordsKey: st.recordsKey, seat: st.seat, signature: st.signature });
};
