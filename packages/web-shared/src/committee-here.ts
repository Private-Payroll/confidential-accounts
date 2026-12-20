/**
 * Who the company's super admins are, and which of its contracts do not yet hold them, read on this device from the chain
 * at the indexer the person's own wallet names; nothing here reads the service, and a vault's own claim is never proof.
 */
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { whyNotInstallable } from 'midnight-identity/profile/request';

import { HEX64 } from '../../../src/core/crypto.js';
import type { DirectorySeat } from '../../../src/midnight/seat-directory.js';
import { sameCommittee } from '../../../src/midnight/vault-committee.js';
import type { CommitteeReads } from './committee-reads.js';

/** A change of the super admins in progress, as their own signed proposal names it: the committee, its threshold, and each
 * contract it moves with the counter it moves from. */
export interface SuperAdminChangeInProgress {
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
  readonly threshold: number;
  readonly contracts: readonly { readonly address: string; readonly counter: bigint }[];
}

/** Where a contract of the company was found: on the account as adopted or retired, or in the company's own records. */
type FoundBy = 'adopted' | 'retired' | 'created by the company';

/** The super admins as the chain shows them, and every contract the company has made. */
export interface SuperAdminsHere {
  readonly account: string;
  /** Their keys in the chain's order, their threshold, and the account's counter. */
  readonly superAdmins: ContractAuthority;
  /** Why the account's committee is not one `committeeInstallRefusals` allows, or null when it is. */
  readonly refused: string | null;
  readonly inProgress: SuperAdminChangeInProgress | null;
  /** The account first, then every vault, each once: where it was found, who holds it now or why that could not be read,
   * and whether it holds the committee it must hold now (the change in progress's, or else the account's). */
  readonly contracts: readonly {
    readonly contract: 'account' | 'vault';
    readonly address: string;
    readonly foundBy: readonly FoundBy[];
    readonly authority: ContractAuthority | null;
    readonly why: string | null;
    readonly current: boolean;
  }[];
  /** Every contract that is not current, by address: the company is half changed while any is listed. */
  readonly behind: readonly string[];
}

/** The account's committee as the super admins, every contract the company made with its own authority, and which are
 * behind. @throws Error saying why when the account or its authority or lists cannot be read from the chain. */
export async function superAdminsHere(
  reads: CommitteeReads,
  input: {
    readonly account: string;
    readonly createdByTheCompany: readonly string[];
    readonly inProgress: SuperAdminChangeInProgress | null;
  }
): Promise<SuperAdminsHere> {
  const account = input.account.toLowerCase();
  if (!HEX64.test(account))
    throw new Error(
      "a company's account is named by its sixty-four character address, and this is not one. Name the account by its address as the page shows it."
    );
  const read = await reads.accountAt(account);
  if (read === null) {
    throw new Error(
      "the indexer your wallet names does not hold the company's account yet, so who its super admins are cannot " +
        'be read. Wait for your wallet to catch up, then try again.'
    );
  }
  const held = read.authority;
  if ('why' in held)
    throw new Error(`who holds the company's account cannot be read, so its super admins are not known: ${held.why}`);
  if (read.vaults === null) {
    throw new Error(
      "the contract at this address does not read as a company's account: it lists no vaults adopted or retired, so " +
        "the company's contracts cannot be found. Check that the address is the company's account."
    );
  }
  const found = new Map<string, FoundBy[]>();
  const add = (address: string, by: FoundBy) => {
    const at = address.toLowerCase();
    if (at === account) return;
    found.set(at, [...(found.get(at) ?? []), by]);
  };
  for (const v of read.vaults.adopted) add(v, 'adopted');
  for (const v of read.vaults.retired) add(v, 'retired');
  for (const v of input.createdByTheCompany) {
    if (!HEX64.test(v.toLowerCase())) {
      throw new Error(
        `the company's records name a vault by "${v}", which is not an address, so the records are damaged. Reload the page.`
      );
    }
    add(v, 'created by the company');
  }

  const must =
    input.inProgress === null
      ? { committee: held.committee, threshold: held.threshold }
      : { committee: input.inProgress.committee, threshold: input.inProgress.threshold };
  const isCurrent = (a: ContractAuthority): boolean =>
    sameCommittee({ committee: a.committee, threshold: a.threshold }, must);

  const contracts: SuperAdminsHere['contracts'][number][] = [
    { contract: 'account', address: account, foundBy: [], authority: held, why: null, current: isCurrent(held) }
  ];
  for (const [address, foundBy] of found) {
    const vault = await reads.authorityAt(address);
    const at = vault === null ? { why: 'the indexer your wallet names holds no contract at this address.' } : vault;
    contracts.push(
      'why' in at
        ? { contract: 'vault', address, foundBy, authority: null, why: at.why, current: false }
        : { contract: 'vault', address, foundBy, authority: at, why: null, current: isCurrent(at) }
    );
  }
  return {
    account,
    superAdmins: held,
    refused: whyNotInstallable(held),
    inProgress: input.inProgress,
    contracts,
    behind: contracts.filter((c) => !c.current).map((c) => c.address)
  };
}

/** Who holds one contract now, read from the chain, or null when it holds no contract there or its authority cannot be
 * read; a send is judged by this read, never by what the service says it did. */
export async function authorityHere(reads: CommitteeReads, address: string): Promise<ContractAuthority | null> {
  const read = await reads.authorityAt(address.toLowerCase());
  return read === null || 'why' in read ? null : read;
}

/** One super admin as a device shows it: the key the chain's committee holds, and the seat it is named by where one is. */
export interface SuperAdminShown {
  readonly key: { readonly tag: string; readonly value: string };
  /** The believed seat whose entry's opening proves this key, for display only; null where no seat proves it. */
  readonly seat: { readonly seat: string; readonly person: string } | null;
  /** Whether the key is this device's own wallet key. */
  readonly mine: boolean;
}

const sameKey = (
  a: { readonly tag: string; readonly value: string },
  b: { readonly tag: string; readonly value: string }
): boolean => a.tag === b.tag && a.value.toLowerCase() === b.value.toLowerCase();

/** Each committee key in the chain's order, beside the seat whose opening proves it where one does (for display only), and
 * whether this device is a super admin: exactly when its own wallet key is on the committee. */
export function superAdminsShown(
  superAdmins: Pick<ContractAuthority, 'committee'>,
  seats: readonly Pick<DirectorySeat, 'seat' | 'person' | 'committeeKey'>[],
  ownWalletKey: { readonly tag: string; readonly value: string } | null
): { readonly shown: readonly SuperAdminShown[]; readonly iAmOne: boolean } {
  const shown = superAdmins.committee.map((key) => {
    const proved = seats.find((x) => x.committeeKey !== undefined && sameKey(x.committeeKey, key));
    return {
      key: { tag: key.tag, value: key.value },
      seat: proved === undefined ? null : { seat: proved.seat, person: proved.person },
      mine: ownWalletKey !== null && sameKey(ownWalletKey, key)
    };
  });
  return { shown, iAmOne: shown.some((x) => x.mine) };
}

/** Said on every device while the account's committee holds one key: never a refusal, the company's own choice. */
export const ONE_SUPER_ADMIN_LEFT =
  "only one super admin's key holds the company's contracts. If that key is lost, " +
  'nobody can ever change who holds them again. Add another super admin while you can.';

/** Said on every device while the account's committee needs every one of its keys: never a refusal, the company's own choice. */
export const EVERY_SUPER_ADMIN_NEEDED =
  "every super admin's key is needed to change who holds the company's contracts. If any one " +
  'of them is lost, nobody can ever change who holds them again. Add another super admin, or need fewer of them, while you can.';

/** The warning for a committee one lost key would strand (a lone key, or a threshold of its size), or null; never a refusal. */
export function committeeWarning(c: {
  readonly committee: readonly unknown[];
  readonly threshold: number;
}): string | null {
  if (c.committee.length === 1) return ONE_SUPER_ADMIN_LEFT;
  return c.committee.length > 1 && c.threshold >= c.committee.length ? EVERY_SUPER_ADMIN_NEEDED : null;
}

/** The super admins and the company's contracts as a device shows them: `superAdminsHere`, each key shown, and the warning. */
export interface SuperAdminsSeen extends SuperAdminsHere {
  readonly shown: readonly SuperAdminShown[];
  readonly iAmOne: boolean;
  /** `committeeWarning` of the account's committee: one key left, or every key needed; or null. */
  readonly warning: string | null;
}

/** What every device shows of the super admins: `superAdminsHere`, each key shown, and `committeeWarning`; it refuses
 * nothing. */
export async function superAdminsSeenHere(
  reads: CommitteeReads,
  input: Parameters<typeof superAdminsHere>[1] & {
    readonly seats: Parameters<typeof superAdminsShown>[1];
    readonly ownWalletKey: { readonly tag: string; readonly value: string } | null;
  }
): Promise<SuperAdminsSeen> {
  const here = await superAdminsHere(reads, input);
  const { shown, iAmOne } = superAdminsShown(here.superAdmins, input.seats, input.ownWalletKey);
  return { ...here, shown, iAmOne, warning: committeeWarning(here.superAdmins) };
}
