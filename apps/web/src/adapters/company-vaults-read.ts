import { type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import type { CompanyKeys } from 'vaults-core/core/company-key.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { VAULT, type VaultStanding } from 'vaults-core/core/vault-standing.js';
import { VAULT_INFO_KIND } from 'vaults-core/midnight/vault-info-record.js';
import { canNeverBeFinished } from 'vaults-web-shared/vault-never-finished.js';

import type { VaultRow } from './company-rows.js';
import {
  companyKeysQuietlyFor,
  filingJudgeFor,
  openedQuietly,
  type PageView,
  sealedIn,
  storeReachIn,
  vaultOnChainIn,
  walletIndexerIn
} from './filing-judge.js';
import { keyringFor, keysOnTheWayIn } from './keyring-person.js';
import { READ, type Read } from './reads.js';
import { type ChainSeats } from './signers.js';
import { theVaultBuilder } from './vault-builder.js';
import { type VaultPublicMoney, vaultPublicMoney } from './vault-public-money.js';
import { LIST, PROVEN } from './view-asks.js';

/* The vaults of a company, their public money and their names, read on this device. Whatever cannot be read is handed on
 * as not read, never as empty or as unnamed. */

/** A row of the service's list of a company's vaults, as it answers it. */
type ServedVault = { vault: string; recordedAt: string };
const isServedVault = (row: unknown): row is ServedVault => {
  const { vault, recordedAt }: { readonly [part in keyof ServedVault]?: unknown } =
    typeof row === 'object' && row !== null ? row : {};
  return [vault, recordedAt].every((part) => typeof part === 'string');
};
/* A row that does not read as one is left out, so the vault it was for is listed as one with no record. */
const servedVaults = (answer: unknown): ServedVault[] => {
  const { rows }: { readonly rows?: unknown } = typeof answer === 'object' && answer !== null ? answer : {};
  return Array.isArray(rows) ? rows.filter(isServedVault) : [];
};

/** What the chain holds of the approvals: the company's, and the vaults that have a number of their own. */
interface VaultNumbers {
  readonly company: number | null;
  readonly own: readonly { readonly vault: string; readonly threshold: number }[];
}

const wholeApprovals = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1;

/** The approvals a vault's runs need: its own number where the chain gives it one, else the company's; null where that is not a whole number of one or more. */
const approvalsOfVault = (numbers: VaultNumbers, vault: string): number | null => {
  const own = numbers.own.find((v) => v.vault.toLowerCase() === vault.toLowerCase());
  const n = own === undefined ? numbers.company : own.threshold;
  return wholeApprovals(n) ? n : null;
};

/** The vaults the company's account adopted, and those it retired, which may still hold money, as the person's own wallet
 * read them. One the service sent no row for has no record; one the account never held is a set-up not finished. */
const vaultsAsTheChainHoldsThem = (
  served: readonly ServedVault[],
  { adopted, retired }: { readonly adopted: readonly string[]; readonly retired: readonly string[] },
  numbers: VaultNumbers,
  standings: ReadonlyMap<string, VaultStanding>
): readonly VaultRow[] => {
  const lower = (v: string): string => v.toLowerCase();
  const held = new Set(adopted.map(lower));
  const past = new Set(retired.map(lower));
  const listed = new Set(served.map((r) => lower(r.vault)));
  /* What the chain says of a vault: adopted, with the approvals its runs need where the chain gave them, or retired. */
  const onChain = (vault: string): Pick<VaultRow, 'adopted' | 'approvals' | 'retired'> => {
    if (past.has(lower(vault))) return { retired: true };
    if (!held.has(lower(vault))) return {};
    const approvals = approvalsOfVault(numbers, vault);
    return { adopted: true, ...(approvals === null ? {} : { approvals }) };
  };
  /* In the account's own order, which the wallet's window counts in too, so "vault 2" is one vault on both. */
  const place = [...held, ...past];
  const placeOf = (vault: string): number => {
    const at = place.indexOf(lower(vault));
    return at < 0 ? place.length : at;
  };
  return [
    ...served.map((r) => ({
      vault: r.vault,
      recordedAt: r.recordedAt,
      /* One the account never held was sent and not yet adopted. */
      standing: standings.get(lower(r.vault)) ?? VAULT.startOwed,
      ...onChain(r.vault)
    })),
    ...[...held, ...past]
      .filter((v) => !listed.has(v))
      .map((v) => ({
        vault: v,
        recordedAt: null,
        /* One this device reads as not started is said as that first: it can take and pay nothing. */
        standing: standings.get(v) === VAULT.startOwed ? VAULT.startOwed : VAULT.noRecord,
        ...onChain(v)
      }))
  ].sort((a, b) => placeOf(a.vault) - placeOf(b.vault));
};

/** Where each vault the account adopted or retired stands, from this device's own read of it at the wallet's indexer. */
const standingsRead = async (
  view: PageView,
  { adopted, retired }: { readonly adopted: readonly string[]; readonly retired: readonly string[] }
): Promise<ReadonlyMap<string, VaultStanding>> => {
  const standingOf = async (vault: string): Promise<VaultStanding> => {
    const indexer = await walletIndexerIn(view);
    if (indexer === null) return VAULT.unknown;
    const read = await vaultOnChainIn(view, vault, indexer);
    if (!read.onChain) return VAULT.unknown;
    return read.started ? VAULT.held : VAULT.startOwed;
  };
  const read = await Promise.allSettled(adopted.map(standingOf));
  /* A vault that cannot be read is said as unknown, never as one to set up. */
  const standings = adopted.map((v, i) => {
    const one = read[i];
    return [v.toLowerCase(), one?.status === 'fulfilled' ? one.value : VAULT.unknown] as const;
  });
  /* A retired vault is set up and closed: what it holds is all that is asked of it. */
  return new Map([...standings, ...retired.map((v) => [v.toLowerCase(), VAULT.held] as const)]);
};

/** What the person's own wallet read of the company's account, with the service's row for each of its vaults. The approvals
 * are the answer's `approvals`, never its `threshold`, which is the account's maintenance committee's. */
export async function chainOfTheCompany(
  view: PageView,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>
): Promise<{
  vaults: Read<readonly VaultRow[]>;
  approvals: Read<number>;
  holders: Read<ChainSeats>;
}> {
  const label = sealed.companyLabel ?? null;
  const address = sealed.contractAddress ?? null;
  if (label === null || address === null)
    return { vaults: { of: READ.unreadable }, approvals: { of: READ.unreadable }, holders: { of: READ.unreadable } };
  const [answer, holders] = await Promise.all([
    view.list(LIST.vaults).catch(() => null),
    view.holders().catch(() => null)
  ]);
  if (holders === null)
    return { vaults: { of: READ.unreadable }, approvals: { of: READ.unreadable }, holders: { of: READ.unreadable } };
  const needed = holders.approvals;
  const approvals: Read<number> =
    Number.isSafeInteger(needed) && needed >= 1 ? { of: READ.read, value: needed } : { of: READ.unreadable };
  const { adoptedVaults: adopted, retiredVaults: retired } = holders;
  /* A wallet that does not say which vaults were retired leaves the list unread, since one of them may hold money. */
  const vaults: Read<readonly VaultRow[]> =
    retired === undefined
      ? { of: READ.unreadable }
      : {
          of: READ.read,
          value: vaultsAsTheChainHoldsThem(
            servedVaults(answer),
            { adopted, retired },
            { company: approvals.of === READ.read ? approvals.value : null, own: holders.vaultThresholds ?? [] },
            await standingsRead(view, { adopted, retired })
          )
        };
  return { vaults, approvals, holders: { of: READ.read, value: holders } };
}

/** The vaults of the company `view` reads, as `chainOfTheCompany` reads them; unreadable when the company names no
 * account yet, or the wallet's read fails. */
export async function vaultListOf(
  view: PageView,
  sealed: Pick<SealedAccount, 'companyLabel' | 'contractAddress'>
): Promise<Read<readonly VaultRow[]>> {
  return (await chainOfTheCompany(view, sealed)).vaults;
}

/** What the vault holds in public money, read at the indexer the person's own wallet names, afresh for each `round`. Null
 * when it could not be read, which is never shown as nothing held. */
export async function readVaultPublicMoney(
  personId: string,
  view: PageView,
  vault: string,
  round = 0
): Promise<VaultPublicMoney | null> {
  try {
    if (!(await keyringFor(personId))) return null;
    const sealed = await sealedIn(view);
    const label = sealed.companyLabel ?? null;
    const address = sealed.contractAddress ?? null;
    if (label === null || address === null) return null;
    const indexer = await walletIndexerIn(view);
    if (indexer === null) return null;
    return await vaultPublicMoney(() => vaultOnChainIn(view, vault, indexer, round));
  } catch {
    return null;
  }
}

/**
 * Asks who held the vault when it was deployed, judged against that deploy's own super admins, and the name the answer
 * is kept under.
 */
const FIRST_HELD = { holders: 'at-its-deploy', layer: 'chain-read:first-held:' } as const;

/**
 * Whether keys other than the company's held the vault first, as the chain shows its deploy to this person's own wallet's
 * indexer: such a vault can never be set up. False while that cannot be read, since setting it up reads it again.
 */
export const firstHeldByOthers = (view: PageView, vault: string): Promise<boolean> =>
  canNeverBeFinished(async () => {
    const account = readAccountAddress((await sealedIn(view)).contractAddress);
    const indexer = await walletIndexerIn(view);
    if (account === null || indexer === null) return null;
    if (!(await vaultOnChainIn(view, vault, indexer)).onChain) return null;
    const { vaultAsDeployed } = await theVaultBuilder();
    if (vaultAsDeployed === undefined) return null;
    const asked = { vault: vault.toLowerCase(), account, holders: FIRST_HELD.holders, indexer };
    return view.layer(FIRST_HELD.layer + asked.vault, () => vaultAsDeployed(asked));
  });

/**
 * What `readVaultName` answers for a name it could not read, as against one never filed, when the caller asks for the
 * difference.
 */
export const NAME_NOT_READ: unique symbol = Symbol();

/** The name the company filed for the vault, opened here and believed only as far as the company's directory believes its
 * filer. Null when there is none to show; `unread`, when given, answers instead for one that could not be read. */
export async function readVaultName(personId: string, view: PageView, vault: string): Promise<string | null>;
export async function readVaultName(
  personId: string,
  view: PageView,
  vault: string,
  unread: typeof NAME_NOT_READ
): Promise<string | null | typeof NAME_NOT_READ>;
export async function readVaultName(
  personId: string,
  view: PageView,
  vault: string,
  unread?: typeof NAME_NOT_READ
): Promise<string | null | typeof NAME_NOT_READ> {
  const notRead = unread ?? null;
  view.declare({ records: [{ store: PROVEN.company, kind: VAULT_INFO_KIND, id: vault.toLowerCase() }] });
  try {
    if (!(await keyringFor(personId))) return notRead;
    const sealed = await sealedIn(view);
    const label = sealed.companyLabel ?? null;
    const address = readAccountAddress(sealed.contractAddress);
    if (label === null || address === null) return notRead;
    const keys = await keysOnTheWayIn(view.company);
    if (keys === null) return notRead;
    const account = await openedQuietly(view, sealed);
    if (account === null) return notRead;
    const companyKeys: CompanyKeys = await companyKeysQuietlyFor(view, sealed, {
      signingPublicKey: keys.signingPublicKey
    });
    const judge = filingJudgeFor(view, label as CompanyLabel, address, companyKeys, async () => account);
    const { vaultInfoHere, vaultInfoRecordsRead } = await import('vaults-web-shared/vault-info-here.js');
    const records = vaultInfoRecordsRead(view.company, judge, storeReachIn(view));
    const filed = await vaultInfoHere({ companyKeys, records }, vault);
    if (filed.state === 'unread') return notRead;
    return filed.state === 'named' && filed.name.trim() !== '' ? filed.name : null;
  } catch {
    return notRead;
  }
}
