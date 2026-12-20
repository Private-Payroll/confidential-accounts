/** The signer's own material goes in to a circuit and never comes back out to anything that writes; the write has no
 * symptom, so the cases assert on what reached the store rather than on what the write returned. */
import { canonicalContractAddress, CompactError } from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it } from 'vitest';

import type { AccountPrivateState } from '../../../contracts/src/witnesses.js';
import { fromHex, toHex } from '../../../src/core/crypto.js';
import { recordAnswering } from './account-record.js';
import {
  type AccountHalfStore,
  derivedPrivateState,
  NotStagedOnThisDevice,
  signerHalfOf,
  type SignerMaterial,
  SignerMaterialHeldInMemory,
  type StorableHalf
} from './private-state.js';

/** Deterministic thirty-two bytes, so a failure fails the same way twice. */
const bytes32 = (seed: number): string => {
  let out = '';
  for (let i = 0; i < 32; i++) out += ((seed * 31 + i * 7) % 256).toString(16).padStart(2, '0');
  return out;
};

const ADA: SignerMaterial = {
  signingSecret: bytes32(1),
  blinding: bytes32(2),
  scope: bytes32(3)
};

/** A whole record for a write: this signer's half, no pinned path, and what the case stages; any other field refuses. */
const aRecord = (staged: Partial<AccountPrivateState>): AccountPrivateState =>
  recordAnswering({ ...signerHalfOf(ADA), pinnedPath: null, ...staged }, (field) => new NotStagedOnThisDevice(field));

const A_CONTRACT = 'aa'.padEnd(64, '0');
const ANOTHER_CONTRACT = 'bb'.padEnd(64, '0');
const ID = 'device-side:acc_1';

/** A store that records what it was asked and given, keeping the address it was called with on every entry, so a
 * store that remembered an address underneath would fail the case about answering under the wrong contract. */
const aStore = (initial: unknown = undefined) => {
  const reads: { address: string; id: string }[] = [];
  const writes: { address: string; id: string; half: StorableHalf }[] = [];
  const removed: { address: string; id: string }[] = [];
  const cleared: string[] = [];
  let held = initial;
  const store: AccountHalfStore = {
    get: async (address, id) => {
      reads.push({ address, id });
      return held;
    },
    set: async (address, id, half) => {
      writes.push({ address, id, half });
      held = half;
    },
    /* A removal is not a write of an empty half: recording one would give a case that removes and reads `writes` a phantom. */
    remove: async (address, id) => {
      removed.push({ address, id });
      held = undefined;
    },
    clear: async (address) => {
      cleared.push(address);
      held = undefined;
    }
  };
  return { store, reads, writes, removed, cleared, held: () => held };
};

/** The provider as a device would build it, with one signer's material held. */
const aDevice = (opts: { material?: SignerMaterial | null; stored?: unknown } = {}) => {
  const memory = new SignerMaterialHeldInMemory();
  const material = opts.material === undefined ? ADA : opts.material;
  if (material !== null) memory.hold(ID, material);
  const backing = aStore(opts.stored);
  const provider = derivedPrivateState({
    signerMaterial: (id) => memory.for(id),
    accountHalf: backing.store,
    canonicalAddress: canonicalContractAddress
  });
  return { provider, memory, ...backing };
};

describe('what a keyring entry becomes when a circuit asks for it', () => {
  /* RED WHEN any of the three is read off another field: a value of the right width, and "not a signer" from a sound device. */
  it('reads each of the three off the field it is named for', () => {
    const half = signerHalfOf(ADA);
    expect([toHex(half.secretKey), toHex(half.blinding), toHex(half.scope)]).toEqual([
      ADA.signingSecret,
      ADA.blinding,
      ADA.scope
    ]);
  });

  /* A scope filled in makes a leaf the account does not hold, and nothing says so.
     RED WHEN the absence is defaulted to anything at all, so the call returns a half rather than throwing. */
  it('REFUSES material written before vault scopes were recorded', () => {
    const { scope: _dropped, ...before } = ADA;
    expect(() => signerHalfOf(before)).toThrow(/vault scopes were recorded/);
  });

  /* RED WHEN the refusal tests the value's truthiness rather than the empty string and the absence by name. */
  it('REFUSES a scope that is present and empty, not only one that is absent', () => {
    expect(() => signerHalfOf({ ...ADA, scope: '' })).toThrow(/vault scopes were recorded/);
  });

  /* RED WHEN the width check is removed: the circuit's refusal for a short key names the signer, not the key. */
  it('REFUSES a signing key that is not thirty-two bytes, naming the width', () => {
    expect(() => signerHalfOf({ ...ADA, signingSecret: 'aabbcc' })).toThrow(/3 bytes and a signer's is thirty-two/);
  });
});

describe('the record a governed call is handed', () => {
  /* RED WHEN the composed record takes the signer's three from the store instead of from memory. */
  it("composes the signer's own three with what the account staged", async () => {
    const d = aDevice({ stored: { assetId: new Uint8Array([7]), changeAmount: 500n } });
    const v = d.provider.forContract(A_CONTRACT);

    const record = (await v.get(ID))!;
    expect({
      secretKey: toHex(record.secretKey),
      assetId: record.assetId === undefined ? 'absent' : [...record.assetId].join(),
      changeAmount: record.changeAmount
    }).toEqual({ secretKey: ADA.signingSecret, assetId: '7', changeAmount: 500n });
  });

  /* An approval reads only the approver's three and a public path, so this is a complete record for it.
     RED WHEN the composition refuses or answers null with nothing stored: only the raising device could then approve. */
  it('composes a complete record for an approval on a device that has staged nothing', async () => {
    const d = aDevice({ stored: undefined });
    const v = d.provider.forContract(A_CONTRACT);

    const record = (await v.get(ID))!;
    expect([toHex(record.secretKey), toHex(record.blinding), toHex(record.scope)]).toEqual([
      ADA.signingSecret,
      ADA.blinding,
      ADA.scope
    ]);
  });

  /* RED WHEN: a field this device never staged reads as nothing, and the call fails inside the circuit without naming it. */
  it('refuses, by name, a field of the account this device has not staged', async () => {
    const d = aDevice({ stored: undefined });
    const record = (await d.provider.forContract(A_CONTRACT).get(ID))!;
    expect(() => record.assetBlinding).toThrow(NotStagedOnThisDevice);
    expect(() => record.proposalSalt).toThrow(/"proposalSalt"/);
  });

  /* RED WHEN a missing entry composes a record anyway: the circuit would run on values that prove nothing and fail inside. */
  it('answers with nothing when this device holds no material for that company', async () => {
    const d = aDevice({ material: null });
    const v = d.provider.forContract(A_CONTRACT);
    expect(await v.get(ID)).toBeNull();
  });

  /* The stored half may be handed back by somebody else, and a forged path tells a real signer they are not one.
     RED WHEN the store's answer is spread in unstripped: the pin, the flag or another signer's secret arrives. */
  it('takes no forged path and no key from what the store handed back', async () => {
    const d = aDevice({
      stored: {
        secretKey: new Uint8Array(32).fill(9),
        blinding: new Uint8Array(32).fill(9),
        scope: new Uint8Array(32).fill(9),
        pinnedPath: { leaf: new Uint8Array(32), path: [] },
        pinAnyLeaf: true,
        assetId: new Uint8Array([7])
      }
    });
    const v = d.provider.forContract(A_CONTRACT);

    const record = (await v.get(ID))!;
    expect({
      pinnedPath: record.pinnedPath,
      pinAnyLeaf: 'pinAnyLeaf' in record,
      secretKey: toHex(record.secretKey)
    }).toEqual({ pinnedPath: null, pinAnyLeaf: false, secretKey: ADA.signingSecret });
  });
});

describe('what the write-back after a settled call is allowed to keep', () => {
  /* The write-back runs after a call that settled, unseen; a store handed the whole record would hold a signing key.
     RED WHEN the drop keeps everything, or any one of the five. */
  it('writes the account half and none of the five', async () => {
    const d = aDevice();
    const v = d.provider.forContract(A_CONTRACT);

    await v.set(
      ID,
      aRecord({
        secretKey: new Uint8Array(32).fill(1),
        blinding: new Uint8Array(32).fill(2),
        scope: new Uint8Array(32).fill(3),
        pinnedPath: { leaf: new Uint8Array(32), path: [] },
        pinAnyLeaf: true,
        assetId: new Uint8Array([7]),
        changeAmount: 500n
      })
    );

    expect(Object.keys(d.writes[0]!.half).sort()).toEqual(['assetId', 'changeAmount']);
  });

  /* The asset blinding is meant to be written, so a record carrying the signing key there passes every name check.
     RED WHEN the comparison against this device's own material is removed and the store holds the key. */
  it("REFUSES a write whose allowed field carries the signer's own key", async () => {
    const d = aDevice();
    const v = d.provider.forContract(A_CONTRACT);

    await expect(
      v.set(ID, aRecord({ assetBlinding: fromHex(ADA.signingSecret), assetId: new Uint8Array([7]) }))
    ).rejects.toThrow(/own key material to storage under the name "assetBlinding"/);
    expect(d.writes).toEqual([]);
  });

  /* RED WHEN `set` stops calling the store: the salt four governance circuits recompute a round's identity from is lost. */
  it('does write the account half rather than discarding it', async () => {
    const d = aDevice();
    const v = d.provider.forContract(A_CONTRACT);
    await v.set(ID, aRecord({ assetId: new Uint8Array([7]) }));

    expect(d.writes.map((w) => [w.address, w.id, [...(w.half.assetId ?? [])].join()])).toEqual([[A_CONTRACT, ID, '7']]);
  });
});

describe('which company a read is about', () => {
  /* RED WHEN the address stops being handed to the store, or one view answers under another's: a store keeping its own
     address answers from whichever contract was addressed last. */
  it('asks the store under the address the view was opened for, each time', async () => {
    const d = aDevice();
    const one = d.provider.forContract(A_CONTRACT);
    const other = d.provider.forContract(ANOTHER_CONTRACT);
    await one.get(ID);
    await other.get(ID);
    await one.get(ID);

    expect(d.reads.map((r) => r.address)).toEqual([A_CONTRACT, ANOTHER_CONTRACT, A_CONTRACT]);
  });

  /* RED WHEN: a view is opened for an empty or malformed address, so a company's private state is kept under no company. */
  it('opens no view for something that is not a contract address', () => {
    const d = aDevice();
    expect(() => d.provider.forContract('')).toThrow(CompactError);
    expect(() => d.provider.forContract(`0200${A_CONTRACT}`)).toThrow(CompactError);
  });

  /* RED WHEN the view keeps the address in the case it was given: one company's record would sit under two names. */
  it("names the store's entry in lower case, whatever case the address arrived in", async () => {
    const d = aDevice();
    const view = d.provider.forContract(A_CONTRACT.toUpperCase());
    await view.set(ID, aRecord({ assetId: new Uint8Array([7]) }));

    expect([view.contractAddress, d.writes[0]!.address]).toEqual([A_CONTRACT, A_CONTRACT]);
  });

  /* RED WHEN the provider offers a contract-address setter again: a call could inherit whichever address was set last. */
  it('offers no way to set a contract address outside a view', () => {
    const d = aDevice();
    expect('setContractAddress' in d.provider).toBe(false);
  });
});

describe('the ways a record could leave this device, and the fact that none of them do', () => {
  /* An export of a composed record exports a signing key and an import can forge a path; this device holds no authority.
     RED WHEN any one of the nine returns instead of throwing, or clearing every company reaches the store. */
  it('REFUSES every method that would move a record on or off this device', async () => {
    const d = aDevice();
    const p = d.provider;
    const view = d.provider.forContract(A_CONTRACT);

    /* A renamed or missing method must not read as a refusal, so each must exist and say why it refused. */
    const methods: [string, object][] = [
      ['exportPrivateStates', view],
      ['importPrivateStates', view],
      ['exportSigningKeys', p],
      ['importSigningKeys', p],
      ['setSigningKey', p],
      ['getSigningKey', p],
      ['removeSigningKey', p],
      ['clearSigningKeys', p],
      ['clearAll', p]
    ];
    for (const [name, on] of methods) {
      const method: unknown = Reflect.get(on, name);
      if (typeof method !== 'function') throw new Error(`${name} is not there at all`);
      await expect((async () => Reflect.apply(method, on, []))(), name).rejects.toThrow(
        /is not something this device can do/
      );
    }
    expect(d.cleared, 'clearing every company reached the store').toEqual([]);
  });

  /* RED WHEN releasing keeps the entry: the record is still composed after the company is locked or the person signs out. */
  it('stops composing anything once the material is released', async () => {
    const d = aDevice();
    const v = d.provider.forContract(A_CONTRACT);
    expect(await v.get(ID)).not.toBeNull();

    d.memory.releaseAll();
    expect(await v.get(ID)).toBeNull();
  });
});

describe('the rights a seat was given reach every run it proves', () => {
  it("a seat's rights record is handed to the circuit, and one its scope does not commit to is refused", async () => {
    const { rightsOfRole, rightsScopeOf } = await import('../../../src/core/seat-rights.js');
    const { signerMaterialOf } = await import('./private-state.js');
    const record = rightsOfRole('approver', ['9a'.repeat(32)]);
    const seat = {
      signingSecret: ADA.signingSecret,
      blinding: ADA.blinding,
      scope: rightsScopeOf(record),
      rights: record
    };
    /* RED WHEN: a seat seated with its role's rights proves runs with no record, and every approval it gives fails inside the proof. */
    const half = signerHalfOf(signerMaterialOf(seat));
    expect(half.rights).toMatchObject({ mayRaise: false, mayApprove: true, mayHold: true, everyVault: false });
    expect(toHex(half.rights!.vaults[0]!)).toBe('9a'.repeat(32));
    /* RED WHEN: a record the seat's leaf does not commit to is proved with, and the seat seems to hold rights it does not. */
    expect(() => signerHalfOf(signerMaterialOf({ ...seat, rights: rightsOfRole('admin', ['9a'.repeat(32)]) }))).toThrow(
      /not the ones this seat's leaf commits to/u
    );
    /* A seat on every vault holds no record. */
    expect(signerHalfOf(ADA).rights).toBeNull();
  });

  it('the rights record is never written to storage beside the account half', async () => {
    const { neverPersistedFieldsIn } = await import('../../../src/midnight/what-a-device-may-persist.js');
    /* RED WHEN: a seat's rights are kept a second time outside its saved keys. */
    expect(neverPersistedFieldsIn({ rights: null })).toEqual(['rights']);
  });
});
