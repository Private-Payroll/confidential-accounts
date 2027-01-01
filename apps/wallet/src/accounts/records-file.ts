/** The records of an open wallet, offered for saving as a file. */
import type { Secret } from 'midnight-identity/keys/derivation';
import { RECORDS_FILE, recordsFileOf, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { saveFile } from 'vaults-web-shared/save-file.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

/** The name of a file made at this moment, by the day here. The Swedish way of writing a day is the one that sorts. */
const fileNameAt = (at: number): string =>
  `${RECORDS_FILE}-${new Date(at).toLocaleDateString('sv-SE', { dateStyle: 'short' })}.midnight`;

/** A file that was offered, and how many records are not in it because they could not be read. */
export interface Offered {
  readonly name: string;
  readonly unread: number;
}

/**
 * Offers the records of an open wallet as a file, and notes the day. The browser never says whether it kept the file.
 *
 * @throws StorageError with no file offered.
 */
export async function offerRecords(secret: Secret): Promise<Offered> {
  const store = walletStore();
  const { bytes, unread } = await recordsFileOf(store, secret);
  const at = Date.now();
  const name = fileNameAt(at);
  saveFile(name, bytes);
  const row = { kind: WalletKinds.recordsOffered, value: { at } };
  await store
    .of(walletIdOf(secret))
    .change([row], () => ({ put: [row], answer: undefined }))
    .catch((cause: unknown) => {
      console.warn('The day a file of records was offered was not written down.', cause); // The file was offered all the same.
    });
  return { name, unread };
}
