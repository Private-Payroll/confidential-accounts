/** A retire raised on a device commits to the payload the vault's `retire` hands the account's `vaultGovernance`. */
import { describe, expect, it } from 'vitest';

import { pureCircuits, VaultChange } from '../../../contracts/managed/contract/index.js';
import { governancePayloadOf } from './governance-payload.js';

const VAULT = 'ab'.repeat(32);
const vaultBytes = Uint8Array.from(Buffer.from(VAULT, 'hex'));
/* The account's functions a retire is built from; the anchor's recovery, which no retire reads, is left out. */
const { recoverAnchorPayload: _unread, ...accountPure } = pureCircuits;

describe("A VAULT'S RETIRE, AS A DEVICE RAISES IT", () => {
  it('commits to a retirement of this vault naming nothing else, as the vault carries it', () => {
    const raised = governancePayloadOf({ accountPure }, { kind: 'retire-vault', vault: VAULT });
    /* RED WHEN: the device's payload is not the retire the vault carries (kind retire, this vault, an empty subject),
       so an approved retire could never be carried out. */
    expect(raised).toEqual(pureCircuits.vaultChangePayload(VaultChange.retire, vaultBytes, new Uint8Array(32)));
    /* RED WHEN: a retire is raised as a converter change, which the account would carry at the seat bar instead. */
    expect(raised).not.toEqual(pureCircuits.vaultChangePayload(VaultChange.converter, vaultBytes, new Uint8Array(32)));
  });

  it('is refused by name on a device not given the function, and nothing is built', () => {
    const { vaultChangePayload: _left, ...without } = accountPure;
    /* RED WHEN: a device without the account's function builds some other payload instead of refusing. */
    expect(() => governancePayloadOf({ accountPure: without }, { kind: 'retire-vault', vault: VAULT })).toThrow(
      /function for retiring a vault, so nothing was built/u
    );
  });
});
