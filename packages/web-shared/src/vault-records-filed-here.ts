/** The vault's records as this seat files them, each signed with its key: the wallet's, never loaded by the page. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';

import type { DeviceRecords } from './deposit-on-device.js';
import { HttpSealedPoolStore } from './http-sealed-pool-store.js';
import type { FreshJudge, ThroughTheView } from './sealed-store-reach.js';

/**
 * Each vault record this seat files and reads, signed with its filing key, judged by `judge`, and read, filed and
 * entered through the company's view (`joined`).
 */
export const deviceRecordsFor =
  (signingSecret: Hex, judge: FreshJudge, joined: ThroughTheView): DeviceRecords =>
  (record: WireRecord) =>
    new HttpSealedPoolStore(record, joined, signingSecret, judge);
