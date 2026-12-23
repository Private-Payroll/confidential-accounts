import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { pureCircuits } from 'vaults-contracts/account';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import {
  cellsOf,
  SEALED_KEY_BYTES,
  SEALING_KEY_BYTES,
  sealingKeyPairOf,
  sealPayKeyTo
} from 'vaults-core/midnight/on-chain-seal.js';
import {
  aCallBuilder,
  builtUnchanged,
  type CallHanded,
  fieldHandedIn,
  recordHandedIn
} from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { describe, expect, it } from 'vitest';

import { buildSealToSeatCall, type GovernedCallDeps, RecordChangedByTheCall } from './governed-call-builder.js';
import { anAccountLedger } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';

const ACCOUNT = 'c0'.repeat(32);
const SEAT = '0a'.repeat(32);
const PAY_KEY = `${'2a'.repeat(31)}00`;
const material = { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) };
const own = sealingKeyPairOf(new Uint8Array(32).fill(5));
const sealed = toHex(sealPayKeyTo({ account: ACCOUNT, seat: SEAT, key: PAY_KEY, sealingKey: own.publicKey }));
const chain = { accountState: new Uint8Array([1]), parameters: new Uint8Array([2]) };

const depsHanding = (
  handed: CallHanded[],
  over: { readonly epochs?: bigint; readonly contracts?: GovernedCallDeps['contracts'] } = {}
): GovernedCallDeps => ({
  ledger: Ledger,
  runtimeState: { deserialize: () => new ContractState() },
  accountLedger: () => anAccountLedger({ payKeyEpochs: { size: () => over.epochs ?? 1n } }),
  contracts: over.contracts ?? aCallBuilder(handed),
  accountCompiled: 'COMPILED',
  network: 'undeployed',
  accountZkConfig: NO_KEY_FILES,
  accountPure: pureCircuits,
  prove: async () => ({ serialize: () => new Uint8Array([9]) }),
  random: (n) => new Uint8Array(n).fill(7)
});

describe("A SEAT'S SEAL, BUILT ON ITS OWN DEVICE", () => {
  it("publishes its own key and seals the pay key it proves it holds, under the account's newest epoch, to the seat named", async () => {
    const handed: CallHanded[] = [];
    await buildSealToSeatCall(depsHanding(handed), {
      account: ACCOUNT,
      material,
      sealingKey: toHex(own.publicKey),
      wrap: { recipient: SEAT, sealed, payKey: PAY_KEY },
      chain
    });
    const [call] = handed;
    /* RED WHEN the call is not sealToSeat, or its key, seat or wrap is dropped or handed in another place. */
    expect(call!.asked.circuitId).toBe('sealToSeat');
    expect(call!.asked.args).toEqual([
      { is_some: true, value: cellsOf(own.publicKey, SEALING_KEY_BYTES) },
      fromHex(SEAT),
      { is_some: true, value: cellsOf(fromHex(sealed), SEALED_KEY_BYTES) }
    ]);
    /* RED WHEN the key the circuit proves the caller holds is not under the epoch it seals. */
    expect(fieldHandedIn(call!.asked, 'payKeys')).toEqual({ '0': fromHex(PAY_KEY) });
  });

  it('hands the key under the newest epoch the account it is handed holds, never a number typed in', async () => {
    const handed: CallHanded[] = [];
    await buildSealToSeatCall(depsHanding(handed, { epochs: 2n }), {
      account: ACCOUNT,
      material,
      wrap: { recipient: SEAT, sealed, payKey: PAY_KEY },
      chain
    });
    /* RED WHEN the key is handed under any epoch but the newest the account holds, here epoch 1. */
    expect(fieldHandedIn(handed[0]!.asked, 'payKeys')).toEqual({ '1': fromHex(PAY_KEY) });
  });

  it('builds no wrap on an account that holds no pay key yet', async () => {
    const handed: CallHanded[] = [];
    await expect(
      buildSealToSeatCall(depsHanding(handed, { epochs: 0n }), {
        account: ACCOUNT,
        material,
        wrap: { recipient: SEAT, sealed, payKey: PAY_KEY },
        chain
      })
    ).rejects.toThrow(/holds no pay key/);
    /* RED WHEN a wrap is built for an account with no epoch to seal it under. */
    expect(handed).toEqual([]);
  });

  it('proves nothing when the call changed the record it was handed', async () => {
    const handed: CallHanded[] = [];
    let proved = 0;
    const changing = aCallBuilder(handed, async (asked) => {
      const built = builtUnchanged(asked);
      return { private: { ...built.private, nextPrivateState: { ...recordHandedIn(asked) } } };
    });
    const deps = {
      ...depsHanding(handed, { contracts: changing }),
      prove: async () => ({ serialize: () => new Uint8Array([proved++]) })
    };
    await expect(
      buildSealToSeatCall(deps, { account: ACCOUNT, material, sealingKey: toHex(own.publicKey), chain })
    ).rejects.toThrow(RecordChangedByTheCall);
    /* RED WHEN a seat's own call is proved though its witnesses wrote to the record, so the change would be lost. */
    expect(proved).toBe(0);
  });

  it("hands what it does not carry as the circuit's own none: not set, its cells all zero", async () => {
    const handed: CallHanded[] = [];
    await buildSealToSeatCall(depsHanding(handed), {
      account: ACCOUNT,
      material,
      sealingKey: toHex(own.publicKey),
      chain
    });
    /* RED WHEN an absent wrap is handed as anything but a Maybe not set over the cells its type takes. */
    expect(handed[0]!.asked.args).toEqual([
      { is_some: true, value: cellsOf(own.publicKey, SEALING_KEY_BYTES) },
      new Uint8Array(32),
      { is_some: false, value: cellsOf(new Uint8Array(SEALED_KEY_BYTES), SEALED_KEY_BYTES) }
    ]);
  });

  it('builds nothing for a call that neither publishes nor seals, or a wrap that is not a sealed pay key', async () => {
    const handed: CallHanded[] = [];
    /* RED WHEN an empty seal, or a wrap of another length, is built. */
    await expect(buildSealToSeatCall(depsHanding(handed), { account: ACCOUNT, material, chain })).rejects.toThrow(
      /does neither/
    );
    await expect(
      buildSealToSeatCall(depsHanding(handed), {
        account: ACCOUNT,
        material,
        wrap: { recipient: SEAT, sealed: sealed.slice(2), payKey: PAY_KEY },
        chain
      })
    ).rejects.toThrow(/not a pay key sealed to a seat/);
    expect(handed).toEqual([]);
  });
});
