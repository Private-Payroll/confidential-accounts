/** The company key, and what came with it, that the person's wallet released to this tab for one company. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { OwnCopyOpener } from 'vaults-core/midnight/on-chain-seal.js';
import type { OwnPayKeyOpener } from 'vaults-core/midnight/pay-key-wraps.js';

/** The company key the wallet released and the company it was released for: a payslip key may be derived only from
 * the key for that same company, since one from any other key could never be worked out again. */
let releasedCompanyKey: {
  accountId: string;
  key: Hex;
  /** The company's label the wallet was asked about, which is what a payslip key from `key` names. */
  label: CompanyLabel;
  /** The account the wallet read that label off, or null when the company has none yet. */
  account: AccountAddress | null;
  /** Public. Given in the same answer as the company key, so it is that wallet's. */
  committeeKey: { tag: string; value: string } | null;
  /** Opens the seat's copies of vaults' secrets the wallet opened in the same answer, for the very cells asked. */
  ownCopy?: OwnCopyOpener;
  /** Opens the seat's copies of pay keys the wallet opened in the same answer, for the very copies asked. */
  ownPayKey?: OwnPayKeyOpener;
  /** The copies of pay keys the wallet was handed, whether it opened them or not. */
  payKeysAsked?: ReadonlySet<string>;
} | null = null;

/** The company key this tab holds for `accountId`, or null: a key released for a different company would derive the
 * wrong payslip key, so nothing is substituted. */
export const companyKeyReleasedFor = (accountId: string): Hex | null =>
  releasedCompanyKey?.accountId === accountId ? releasedCompanyKey.key : null;
/** The opener of the vault secrets the wallet released with `accountId`'s key, or undefined when none were asked. */
export const ownCopyReleasedFor = (accountId: string): OwnCopyOpener | undefined =>
  releasedCompanyKey?.accountId === accountId ? releasedCompanyKey.ownCopy : undefined;
/** The opener of the pay keys the wallet released with `accountId`'s key, or undefined when none were asked. */
export const ownPayKeyReleasedFor = (accountId: string): OwnPayKeyOpener | undefined =>
  releasedCompanyKey?.accountId === accountId ? releasedCompanyKey.ownPayKey : undefined;

/** Whether the wallet was handed this copy of a pay key of `accountId`'s on this visit. */
export const payKeyAskedOf = (accountId: string, sealed: string): boolean =>
  releasedCompanyKey?.accountId === accountId && releasedCompanyKey.payKeysAsked?.has(sealed.toLowerCase()) === true;

/* Who is told when the person's wallet releases a company's key to this tab. */
const releaseWatchers = new Set<(accountId: string) => void>();

/** Calls `watch` with the company's id each time the wallet releases that company's key to this tab, so a read that
 * needed it can be made again; the answer stops it. A watcher that throws stops neither the release nor the others. */
export function watchCompanyKeyReleased(watch: (accountId: string) => void): () => void {
  releaseWatchers.add(watch);
  return () => {
    releaseWatchers.delete(watch);
  };
}
/** The public key this person sits on `accountId`'s vault committee with, from the same answer as the company key, or
 * null. The key that signs with it never reaches this page. */
export const committeeKeyReleasedFor = (accountId: string): { tag: string; value: string } | null =>
  releasedCompanyKey?.accountId === accountId ? releasedCompanyKey.committeeKey : null;

/** What was asked of the pay keys of the same company before is kept: a later question about something else answers none of it. */
const withThePayKeysHeld = (
  released: NonNullable<typeof releasedCompanyKey>
): NonNullable<typeof releasedCompanyKey> => {
  const before = releasedCompanyKey;
  if (before === null || before.accountId !== released.accountId || before.account !== released.account)
    return released;
  if (before.ownPayKey === undefined) return released;
  const [now, earlier] = [released.ownPayKey, before.ownPayKey];
  return {
    ...released,
    ownPayKey: now === undefined ? earlier : async (sealed) => (await now(sealed)) ?? earlier(sealed),
    payKeysAsked: new Set([...(before.payKeysAsked ?? []), ...(released.payKeysAsked ?? [])])
  };
};

/** Holds the company key the wallet released, with its company, and tells each watcher. */
export function holdTheCompanyKey(released: NonNullable<typeof releasedCompanyKey>): void {
  releasedCompanyKey = withThePayKeysHeld(released);
  for (const watch of [...releaseWatchers]) {
    try {
      watch(released.accountId);
    } catch {
      /* a watcher's own failure stays the watcher's */
    }
  }
}

/** Forgets the key and everything released with it: a sign-in releases nothing, and a sign-out keeps nothing. */
export function forgetTheReleasedKeys(): void {
  releasedCompanyKey = null;
}
