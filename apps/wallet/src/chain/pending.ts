/**
 * The wallet's record of each payment on its way, sealed in its store: written before the payment leaves, and looked at
 * before the same payment is made again.
 */
import type { Secret } from 'midnight-identity/keys/derivation';
import { aDayPast, type FoundRow, type RowToKeep, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import {
  type KeptSends,
  type OpenSends,
  type PendingSend,
  recordOf,
  sameAtThePress,
  seenByThePerson,
  type SendRecords,
  sendsIn,
  settled,
  type UnreadSend
} from './send-record.js';

const { sends } = WalletKinds;
const EVERY_SEND = { kind: sends, under: [] } as const;

const recordsOf = (secret: Secret) => walletStore().of(walletIdOf(secret));

/** Every payment record of this wallet, read from the store. @throws StorageError */
export async function readSends(secret: Secret): Promise<KeptSends> {
  const [rows = []] = await recordsOf(secret).read([EVERY_SEND]);
  return sendsIn(rows);
}

/**
 * The record is kept until one day after the payment's own deadline. By then, any confirmation screen opened alongside
 * it is too old to be used.
 */
const rowOf = (record: PendingSend): RowToKeep => ({
  kind: sends,
  sub: [record.key],
  value: record,
  until: aDayPast(record.ttlAt)
});

/**
 * Whether a row may go: past its day, its end seen, and no earlier payment that this one repeats still has a card on
 * the screen.
 */
const isOver = (row: FoundRow, now: number, shown: ReadonlySet<string>): boolean => {
  const [record] = sendsIn([row]).records;
  if (record === undefined || row.until === null || row.until > now) return false;
  return record.understood && record.outcome !== null && record.again?.some((key) => shown.has(key)) !== true;
};

/** Changes one record on its own row as it is; one that is gone or cannot be read is left alone. */
async function changeSend(secret: Secret, key: string, changed: (here: PendingSend) => PendingSend): Promise<void> {
  await recordsOf(secret).change([{ kind: sends, sub: [key] }], ([rows = []]) => {
    const [here] = sendsIn(rows).records;
    const next = here === undefined ? undefined : changed(here);
    return { put: next === undefined || next === here ? [] : [rowOf(next)], answer: undefined };
  });
}

/** The payment records of one account of the wallet this secret opens. */
export const sendRecordsFor = (secret: Secret, account: number): SendRecords => ({
  atThePress: async (payment) => sameAtThePress(await readSends(secret), payment),
  write: async (draft, before) => {
    await recordsOf(secret).change([EVERY_SEND], ([rows = []]) => {
      const kept = sendsIn(rows);
      const same = sameAtThePress(kept, draft, before);
      const record = recordOf(draft, account, [...same.keys()]);
      const shown = new Set(kept.records.filter((r) => !r.understood).map((r) => r.key));
      const over = rows.filter((row) => isOver(row, Date.now(), shown));
      return { put: [rowOf(record)], drop: over.map((row) => ({ kind: sends, stored: row.sub })), answer: undefined };
    });
  },
  takeBack: async (key) => {
    const row = { kind: sends, sub: [key] };
    await recordsOf(secret).change([row], () => ({ drop: [row], answer: undefined }));
  },
  leftUnsaved: (key) => changeSend(secret, key, (here) => ({ ...here, unsaved: true })),
  settle: (key, outcome) => changeSend(secret, key, settled(outcome))
});

/** The lowest block that a payment of each account with no end yet was made at, from what the page holds of its records. */
export function openSendsFrom(walletId: string): OpenSends {
  const { records } = sendsIn(walletStore().of(walletId).drawn(sends) ?? []);
  const from = new Map<number, bigint>();
  for (const { account, fromBlock, outcome } of records) {
    if (outcome !== null || fromBlock === undefined) continue;
    const at = BigInt(fromBlock);
    const lowest = from.get(account);
    if (lowest === undefined || at < lowest) from.set(account, at);
  }
  return from;
}

/** Hides a payment whose end the person has seen. */
export const understoodSend = (secret: Secret, key: string): Promise<void> => changeSend(secret, key, seenByThePerson);

/** Lets go of a record that cannot be read, once the person has looked for its payment elsewhere. */
export async function letGoOfUnread(secret: Secret, stored: UnreadSend['stored']): Promise<void> {
  const row = { kind: sends, stored };
  await recordsOf(secret).change([row], ([found = []]) => ({
    // Read again as it is now: one that opens after all is a payment, and stays.
    drop: sendsIn(found).unread.length > 0 ? [row] : [],
    answer: undefined
  }));
}
