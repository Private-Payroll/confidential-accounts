/** The company's records as this seat files a vault's name, each version signed with its key: never loaded by the page. */
import type { Hex } from 'vaults-core/core/crypto.js';

import { HttpCompanyRecordStore } from './http-company-record-store.js';
import type { FreshJudge, ThroughTheView } from './sealed-store-reach.js';
import { type VaultInfoRecords, vaultInfoRecordsOver } from './vault-info-here.js';

export const vaultInfoRecordsFor = (
  accountId: string,
  signingSecret: Hex,
  judge: FreshJudge,
  reach: ThroughTheView
): VaultInfoRecords =>
  vaultInfoRecordsOver(new HttpCompanyRecordStore(accountId, reach, signingSecret, judge), accountId, reach);
