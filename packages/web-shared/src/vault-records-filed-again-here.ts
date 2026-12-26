/** A vault's records filed again on this device, for every signer the directory seats, by a seat that may file them. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { Role } from 'vaults-core/core/types.js';
import { mayFile } from 'vaults-core/midnight/seat-directory.js';
import {
  isALostPoolRace,
  openPool,
  passedOverAbove,
  type SealedNotePool,
  sealPool
} from 'vaults-core/midnight/vault-pool.js';
import { assertNoSeatLosesAccess } from 'vaults-core/midnight/vault-readers-kept.js';

import { fileThePoolTheChainHolds } from './deposit-on-device.js';
import type { RebuildDoors } from './vault-notes-here.js';

export const failedSaying = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type VaultRecordKind = 'pool' | 'deposit-journal' | 'payment-journal';

/** The vault records this device's seat may file: none for a seat it cannot name, a retired one, or a role that files none. */
export async function filableHere(doors: RebuildDoors, said: string[]): Promise<ReadonlySet<VaultRecordKind>> {
  if (doors.seatHere === undefined) return new Set();
  let seat: { readonly role: Role | null; readonly retired: unknown } | null = null;
  try {
    seat = await doors.seatHere();
  } catch (e) {
    said.push(`this device's own seat was not read from the company's directory: ${failedSaying(e)}`);
  }
  if (seat === null || seat.retired !== null) return new Set();
  const kinds = mayFile(seat);
  return new Set((['pool', 'deposit-journal', 'payment-journal'] as const).filter((k) => kinds.includes(k)));
}

export const NOT_SEALED = Object.freeze({
  signersNotRead: 'signers-not-read',
  notFiledHere: 'not-filed-here',
  notFiledFailed: 'not-filed-failed'
} as const);
export type NotSealed = (typeof NOT_SEALED)[keyof typeof NOT_SEALED];

/** A leaving seat's versions the chain vouches for, filed again first, as every read of this vault does, by a seat that may file them. */
export async function leaversVersionsFiledAgain(
  doors: RebuildDoors,
  vault: Hex,
  {
    filable,
    notFiledBecause,
    onChain,
    held
  }: {
    readonly filable: Awaited<ReturnType<typeof filableHere>>;
    readonly notFiledBecause: string;
    readonly onChain: Set<string>;
    readonly held: (n: {
      readonly nonce: string;
      readonly token: string;
      readonly value: bigint | string;
    }) => Promise<string>;
  },
  said: string[],
  leaver: string[]
): Promise<void> {
  if (filable.size < 3) said.push(`${notFiledBecause}; what a seat that left filed is not filed again from here`);
  else
    try {
      const filedAgain = await fileThePoolTheChainHolds({
        vault,
        me: doors.me,
        records: doors.records,
        signers: doors.signers,
        held: async (n) => onChain.has(await held(n))
      });
      said.push(...filedAgain.said);
      leaver.push(...filedAgain.said);
    } catch (e) {
      said.push(`what a seat that left filed could not be checked against the chain: ${failedSaying(e)}`);
    }
}

/** The vault's records a signer the directory seats cannot open yet, as each was last filed before they were seated. */
export async function readersMissing(
  doors: RebuildDoors,
  vault: Hex,
  said: string[],
  unsealed: NotSealed[]
): Promise<VaultRecordKind[]> {
  let ids: string[];
  try {
    ids = (await doors.signers()).map((x) => x.id);
  } catch (e) {
    said.push(
      `who the company's signers are was not read, so no record was sealed to more of them: ${failedSaying(e)}`
    );
    unsealed.push(NOT_SEALED.signersNotRead);
    return [];
  }
  const out: VaultRecordKind[] = [];
  for (const record of ['pool', 'deposit-journal', 'payment-journal'] as const) {
    try {
      const rec = await doors.records(record).get(vault);
      if (rec !== null && ids.some((id) => !rec.wrapped.some((w) => w.signerId === id))) out.push(record);
    } catch {
      /* A record not read is said where it is read for its notes. */
    }
  }
  return out;
}

/** The newest pool and journals filed again unchanged, sealed to every signer the directory seats, by a seat that may file.
 * `pool` and `loaded` are given only when the pool itself still needs it. */
export async function sealedToEverySigner(
  doors: RebuildDoors,
  vault: Hex,
  pool: SealedNotePool | null,
  loaded: Awaited<ReturnType<SealedNotePool['load']>> | null,
  records: readonly VaultRecordKind[],
  filable: ReadonlySet<VaultRecordKind>,
  said: string[],
  unsealed: NotSealed[]
): Promise<void> {
  for (const record of records) {
    if (!filable.has(record)) {
      said.push(
        `this vault's ${record} is not filed again for a signer who cannot open it yet: ` +
          (doors.seatHere === undefined
            ? "a read files nothing, and a seat action in a signer's wallet owes it"
            : "this device's seat may not file it")
      );
      unsealed.push(NOT_SEALED.notFiledHere);
      continue;
    }
    try {
      if (record === 'pool') {
        if (pool !== null && loaded !== null) await pool.save(vault, { notes: loaded.notes }, loaded.readAt);
        continue;
      }
      const store = doors.records(record);
      const rec = await store.get(vault);
      if (rec === null) continue;
      const page = openPool(rec, doors.me.signerId, doors.me.wrappingSecret, {
        record,
        unlabelled: store.unlabelledRecordsFiled === true ? 'accept' : 'refuse'
      });
      const to = await doors.signers();
      await assertNoSeatLosesAccess(
        store,
        rec.wrapped.map((w) => w.signerId),
        to,
        `this vault's ${record}`
      );
      passedOverAbove(store, vault, record, rec.version);
      await store.put(vault, sealPool(vault, page, to, rec.version + 1, record));
    } catch (e) {
      if (isALostPoolRace(e)) continue;
      said.push(`this vault's ${record} was not filed again for a signer who cannot open it yet: ${failedSaying(e)}`);
      unsealed.push(NOT_SEALED.notFiledFailed);
    }
  }
}
