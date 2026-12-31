/** The network's terms, shown once in a browser and never in the way of a payment. */
import { FetchTermsAndConditions } from '@midnightntwrk/wallet-sdk-indexer-client';
import { QueryRunner } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import { OF_THE_BROWSER, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields } from '../accounts/record-checks.js';
import { INDEXER_HTTP_URL, NETWORK } from '../config.js';

export interface TermsSeen {
  /** The hex SHA-256 of the terms document, as the indexer reported it. */
  readonly hash: string;
  /** Where the document is: shown as a link, never fetched. */
  readonly url: string;
  /** When this browser showed them, epoch ms. */
  readonly seenAt: number;
}

/** One row a network, so the terms of a test network never stand in for another's. */
const ROW = { kind: WalletKinds.terms, sub: [NETWORK] };

/** The terms this browser has already shown, or null: one that cannot be read only shows them again. */
export function loadTermsSeen(): TermsSeen | null {
  const rows = walletStore().of(OF_THE_BROWSER).drawn(ROW.kind) ?? [];
  const row = rows.find(({ sub }) => sub[0] === NETWORK);
  if (row?.whole !== true || !isFields(row.value)) return null;
  const { hash, url, seenAt } = row.value;
  return typeof hash === 'string' && typeof url === 'string' && typeof seenAt === 'number'
    ? { hash, url, seenAt }
    : null;
}

/** Keeps that these terms were shown. @throws StorageError; they are then shown again. */
export async function recordTermsSeen({ hash, url }: Pick<TermsSeen, 'hash' | 'url'>): Promise<void> {
  const value: TermsSeen = { hash, url, seenAt: Date.now() };
  await walletStore()
    .of(OF_THE_BROWSER)
    .change([ROW], () => ({ put: [{ ...ROW, value }], answer: undefined }));
}

/** The network's current terms, asked of the indexer.
 * @throws when it does not answer, or the network has set none. */
export async function fetchNetworkTerms(): Promise<{ hash: string; url: string }> {
  const { block } = await QueryRunner.runPromise(FetchTermsAndConditions, {}, { url: INDEXER_HTTP_URL });
  const terms = block?.systemParameters?.termsAndConditions;
  if (!terms) throw new Error('Terms and Conditions are not currently set on the network.');
  return terms;
}
