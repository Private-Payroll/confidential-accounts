/** The company's vaults that are on their way and not finished, found on the chain by any signer's device: adopted and
 * never started, or with an adoption raised and still open. */
import { keyOf } from 'vaults-core/core/company-key.js';
import { type Hex, HEX64, parseCanonical, type Sealed, unseal } from 'vaults-core/core/crypto.js';
import { ADOPT_VAULT } from 'vaults-core/core/proposal-filing.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';

import { refusedBeforeSending } from './hand-over.js';
import { theAccountBeforeAVault } from './vault-born-held-here.js';
import type { CreateVaultDoors } from './vault-doors.js';
import { vaultInfoHere } from './vault-info-here.js';
import { canNeverBeFinished } from './vault-never-finished.js';
import { kindAsked, listedHere } from './vault-page-doors.js';
import { RAN_OUT, standingIfRead } from './vault-start-steps.js';
import { VaultNotBuilt } from './vault-start-stops.js';

type Doors = CreateVaultDoors & { readonly making: { readonly openRounds: () => Promise<readonly string[]> } };

/** What the look found: every vault that waits, and why it could not be finished, or null when it was. */
interface Looked {
  readonly waiting: readonly Hex[];
  readonly unread: string | null;
}

/** Whether a vault these doors would finish for `holders` is refused for how it was made (`canNeverBeFinished`). */
const neverFinishable = (doors: Doors, vault: Hex, holders: Committee): Promise<boolean> =>
  canNeverBeFinished(async () => {
    const indexer = await doors.indexer();
    if (indexer === null || doors.builder.vaultAsDeployed === undefined) return null;
    return doors.builder.vaultAsDeployed({ vault, account: doors.account, holders, indexer });
  });

/** Whether the vault, adopted by the account, waits to be finished: its secret, or a copy of it, was never written. */
async function neverStarted(doors: Doors, vault: Hex, holders: Committee): Promise<boolean> {
  const read = await standingIfRead(doors, vault);
  if (read === null || read === RAN_OUT) throw new Error('one of its vaults was not read');
  return !read.standing.everStarted && !(await neverFinishable(doors, vault, holders));
}

/** The vault a proposal adopts for the first time, or null when it does anything else. */
function adoptedForTheFirstTime(doors: Doors, p: SealedProposal): Hex | null {
  const opening = keyOf(doors.proposals.companyKeys, p.keyEpoch);
  const envelope: { readonly kind: string; readonly sealedPayload: Sealed } = openRecord(
    'proposals',
    p.accountId,
    p.sealed,
    opening
  );
  if (envelope.kind !== ADOPT_VAULT) return null;
  const body: { readonly vault?: unknown; readonly again?: unknown } = parseCanonical(
    unseal(envelope.sealedPayload, opening)
  );
  if (body.again !== undefined) return null;
  const vault = typeof body.vault === 'string' ? body.vault.toLowerCase() : '';
  if (!HEX64.test(vault)) throw new Error('an open proposal to add a vault does not name it');
  return vault as Hex;
}

/**
 * The vaults whose adoption is still open on the account. Also says why, when some other open proposal may hide one:
 * our service may have left out the record that would name its vault.
 */
async function withAnOpenAdoption(doors: Doors): Promise<Looked> {
  const open = (await doors.making.openRounds()).map((id) => id.toLowerCase());
  if (open.length === 0) return { waiting: [], unread: null };
  const p = doors.proposals;
  const [served, here] = await Promise.all([
    p.service.sealedProposals(p.accountId),
    p.directory(kindAsked('proposal'))
  ]);
  const listed = listedHere(here, 'proposal', served, 'proposal');
  const byChainId = new Map([...listed, ...listed.setAside].map((r) => [String(r.chainId).toLowerCase(), r]));
  const waiting: Hex[] = [];
  let unread: string | null = null;
  for (const id of open) {
    const record = byChainId.get(id);
    try {
      if (record === undefined)
        throw new Error("the network holds a proposal open that the company's records given here do not show");
      const vault = adoptedForTheFirstTime(doors, record);
      if (vault !== null) waiting.push(vault);
    } catch (e) {
      unread = messageOf(e);
    }
  }
  return { waiting, unread };
}

/** The adopted vaults never started: those the one read of them all shows started are asked nothing more. */
async function adoptedAndNotStarted(doors: Doors, adopted: readonly Hex[], holders: Committee): Promise<Looked> {
  if (adopted.length === 0) return { waiting: [], unread: null };
  const indexer = await doors.indexer();
  const together =
    indexer === null
      ? null
      : await doors.builder.vaultsOnChain({ indexer, vaults: adopted }).catch(() => {
          /* The vaults are then asked for one by one. */
          return null;
        });
  const started = (together ?? []).map((v) => v.onChain && v.started);
  const rest = adopted.filter((_, i) => started[i] !== true);
  const read = await Promise.allSettled(rest.map((v) => neverStarted(doors, v, holders)));
  const failed = read.find((r) => r.status === 'rejected');
  return {
    waiting: rest.filter((_, i) => {
      const one = read[i];
      return one?.status === 'fulfilled' && one.value;
    }),
    unread: failed === undefined ? null : messageOf(failed.reason)
  };
}

/**
 * Every vault of the company that waits to be finished and can be: adopted and never started, or being adopted, as the
 * chain shows it now, in one order on every device. A part that could not be read is said, and hides no other part.
 */
export async function vaultsNotFinished(doors: Doors): Promise<Looked> {
  try {
    const { adoptedVaults, committee, threshold } = await theAccountBeforeAVault(doors);
    const adopted = adoptedVaults.map((v) => v.toLowerCase() as Hex);
    const holders: Committee = { committee: committee.map((k) => ({ tag: k.tag, value: k.value })), threshold };
    const [of, opening] = await Promise.all([
      adoptedAndNotStarted(doors, adopted, holders),
      withAnOpenAdoption(doors).catch((e: unknown): Looked => ({ waiting: [], unread: messageOf(e) }))
    ]);
    const never = await Promise.all(opening.waiting.map((v) => neverFinishable(doors, v, holders)));
    return {
      waiting: [...new Set([...of.waiting, ...opening.waiting.filter((_, i) => !never[i])])].sort(),
      unread: of.unread ?? opening.unread
    };
  } catch (e) {
    if (e instanceof VaultNotBuilt) throw refusedBeforeSending(e);
    return { waiting: [], unread: messageOf(e) };
  }
}

/** The name the company filed for a vault, or null when it has none this device can read. */
export async function nameFiledFor(doors: CreateVaultDoors, vault: Hex): Promise<string | null> {
  if (doors.vaultInfo === undefined) return null;
  try {
    const read = await vaultInfoHere({ companyKeys: doors.proposals.companyKeys, records: doors.vaultInfo }, vault);
    return read.state === 'named' && read.name.trim() !== '' ? read.name : null;
  } catch {
    /* A name not read is told as none. */
    return null;
  }
}
