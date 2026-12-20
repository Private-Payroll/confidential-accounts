/** Each seat's sealing key on the company's account, put into the chain's own state as the seat's wallet publishes it. */
import { CompactTypeBytes, CompactTypeVector } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import type { Identity } from 'midnight-identity';
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';

import { ownCopyOpenerFor, ownPayKeyOpenerFor } from '../../apps/wallet/src/keyring/own-copy-opener.js';
import { fieldPathsOf } from '../../packages/web-shared/src/ledger-field-paths.js';
import { fromHex, type Hex } from '../../src/core/crypto.js';
import {
  cellCountOf,
  cellsOf,
  SEALING_KEY_BYTES,
  sealingKeyPairOf,
  type SecretReader
} from '../../src/midnight/on-chain-seal.js';
import type { ASeat } from '../../src/testing/a-seat-that-opens-its-own-copy.js';
import ACCOUNT_INFO from '../managed/compiler/contract-info.json' with { type: 'json' };

const SEALING_KEYS = fieldPathsOf(ACCOUNT_INFO).find((f) => f.name === 'sealingKeys')?.path;
const SEAT = new CompactTypeBytes(32);
const KEY = new CompactTypeVector(cellCountOf(SEALING_KEY_BYTES), SEAT);

/** Seat `n` of the company as its wallet holds it: its leaf, the sealing key it publishes, and its own openers. */
export function theWalletsSeat(identity: Identity, label: CompanyLabel, n: number, leaf: Hex): ASeat {
  const { publicKey } = sealingKeyPairOf(seatKeysFor(identity, label, n).sealingSeed);
  return {
    seat: leaf.toLowerCase() as Hex,
    sealingKey: publicKey,
    open: ownCopyOpenerFor(identity, label, n, leaf),
    payKeyAt: (account) => ownPayKeyOpenerFor(identity, label, n, { account, leaf })
  };
}

/* The state at `path` below `at` with every reader's key in its map; arrays above it are built again, the rest kept. */
const withKeys = (at: L.StateValue, path: readonly number[], readers: readonly SecretReader[]): L.StateValue => {
  const [step, ...rest] = path;
  if (step === undefined) {
    const map = readers.reduce(
      (m, r) =>
        m.insert(
          { value: SEAT.toValue(fromHex(r.seat)), alignment: SEAT.alignment() },
          L.StateValue.newCell({
            value: KEY.toValue(cellsOf(r.sealingKey, SEALING_KEY_BYTES)),
            alignment: KEY.alignment()
          })
        ),
      at.asMap() ?? new L.StateMap()
    );
    return L.StateValue.newMap(map);
  }
  const cells = at.asArray();
  if (cells === undefined) throw new Error("the account's state is not laid out as its field table says");
  return cells.reduce(
    (next, v, i) => next.arrayPush(i === step ? withKeys(v, rest, readers) : v),
    L.StateValue.newArray()
  );
};

/** Puts each reader's sealing key on the account at `account` in `chain`'s state; no circuit writes them yet. */
export function sealingKeysPublished(
  chain: { state: L.LedgerState },
  account: string,
  readers: readonly SecretReader[]
): void {
  if (SEALING_KEYS === undefined) throw new Error("the account's field table names no sealingKeys");
  const held = chain.state.index(account);
  if (held === undefined) throw new Error(`the chain holds no contract at ${account}`);
  chain.state = chain.state.updateIndex(
    account,
    new L.ChargedState(withKeys(held.data.state, SEALING_KEYS, readers)),
    held.balance
  );
}
