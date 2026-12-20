/** The facts a deployed contract keeps for good, recorded per released version and held against the build and the
 * wallet, so a change that would leave deployed contracts unreadable or unspendable goes red before it ships. */
import { beforeAll, describe, expect, it } from 'vitest';

import { COMPANY_LABEL_ENTRY } from '../../packages/identity/src/profile/company-label.js';
import { RELEASED_VERSIONS, UNRELEASED_VERSION } from '../../packages/identity/src/wallet/released-versions.js';
import { compiledVaultLedgerShape } from '../../src/midnight/vault-ledger-shape.js';
import {
  ACCOUNT_FIELDS_THE_WALLET_READS,
  entryDigestOf,
  fieldPathOf,
  newestVersionIn,
  readFrozenFacts,
  RECORDED_CONTRACTS,
  type VersionFacts,
  versionsInForce,
  walletReadFactsOf
} from './frozen-facts.js';
import { factsOfTheBuild } from './frozen-facts-of-the-build.js';

/** Each released version's entry, by the digest it was frozen with; the unreleased version's is written from the build. */
const PINNED: Readonly<Record<string, string>> = {
  '1': 'f7d4831775fd55a089c240f5bde6064d71ff71770cc8309a0e060595fff9cc50'
};

const RECORD = readFrozenFacts();
const RECORDED = RECORD[String(newestVersionIn(RECORD))]!;
let built: VersionFacts;

beforeAll(async () => {
  built = await factsOfTheBuild(RECORDED);
});

describe('the record is only ever added to, names released versions only, and its newest is the newest released', () => {
  it('every released version is exactly the entry it was frozen as, and the unreleased version is in the record', () => {
    /* RED WHEN a released version's facts change, a version is added or removed without its pin, or the unreleased one is missing. */
    const frozen = Object.entries(RECORD).filter(([v]) => Number(v) !== UNRELEASED_VERSION);
    expect(frozen.map(([v]) => v).sort()).toEqual(Object.keys(PINNED).sort());
    for (const [v, facts] of frozen) expect(entryDigestOf(facts), `version ${v}`).toBe(PINNED[v]);
    expect(UNRELEASED_VERSION === undefined || String(UNRELEASED_VERSION) in RECORD).toBe(true);
  });

  it('every version in the record is on the released list, and the newest of each is the same version', () => {
    const released = RELEASED_VERSIONS.map((v) => v.version);
    /* RED WHEN the record holds a version the released list does not, or a newer version is released and its facts are not recorded. */
    for (const v of Object.keys(RECORD)) expect(released).toContain(Number(v));
    expect(newestVersionIn(RECORD)).toBe(RELEASED_VERSIONS[0]!.version);
  });
});

describe.each(RECORDED_CONTRACTS)('the %s of the newest released version, as built', (contract) => {
  it('keeps every field where it was, stored as it was, holding what it held', () => {
    /* RED WHEN a field is added, removed, moved, renamed or holds another shape: a deployed contract's fields are read by place. */
    expect(built[contract].fields).toEqual(RECORDED[contract].fields);
    expect(built[contract].slots).toEqual(RECORDED[contract].slots);
  });

  it('works out every derivation as it did, on both input sets', () => {
    /* RED WHEN a derivation's output changes on either side of a branch or range, or one is added or removed. */
    expect(built[contract].derivations).toEqual(RECORDED[contract].derivations);
  });

  it('has each proving circuit write the fields it wrote, and no other', () => {
    /* RED WHEN a proving circuit writes one more field or one fewer, or a circuit is added or removed. */
    expect(built[contract].writes).toEqual(RECORDED[contract].writes);
  });

  it('reads the same private state, keeps the same device fields, and calls other contracts with the same arguments', () => {
    /* RED WHEN a witness changes, a field a device keeps is renamed, added or retyped, or a call into another contract changes. */
    expect(built[contract].witnesses).toEqual(RECORDED[contract].witnesses);
    expect(built[contract].device).toEqual(RECORDED[contract].device);
    expect(built[contract].calls).toEqual(RECORDED[contract].calls);
  });
});

describe("what depends on a contract's own address", () => {
  it('every derivation inside the account that approvals, holds, run ids and batch payees are keyed on gives what it gave', () => {
    /* RED WHEN an approval or release nullifier, a governance or run id, or a batch payee's leaf is worked out another way. */
    expect(built.atAnAddress.account).toBe(RECORDED.atAnAddress.account);
    expect(built.atAnAddress.internal).toEqual(RECORDED.atAnAddress.internal);
  });

  it("each circuit keys a hold and an anchor seat on the account's address as it did, and a hold is released by the key it was placed under", () => {
    /* RED WHEN a call site passes its arguments in another order, or holdRun and releaseHold key a hold differently. */
    expect(built.atAnAddress.callSites).toEqual(RECORDED.atAnAddress.callSites);
    expect(new Set(built.atAnAddress.callSites.holderKeyOf!.map((s) => s.key)).size).toBe(1);
  });

  it('the facts at an address are worked out at the recorded vault address', () => {
    /* RED WHEN the address the facts are worked out at moves from the recorded one. */
    expect(built.atAnAddress.vault).toBe(RECORDED.atAnAddress.vault);
  });
});

describe("the wallet finds a person's registry entries as it did", () => {
  it('works out the same registry key, sealing key and tags on every network, and seals an entry the recorded way', () => {
    /* RED WHEN a registry key, sealing key or tag is worked out another way, or an entry is sealed with another layout or binding. */
    expect(built.registry.inTheWallet).toEqual(RECORDED.registry.inTheWallet);
  });
});

describe.each(versionsInForce(RECORD))(
  "the wallet reads a company on version %s by that version's recorded places",
  (_, facts) => {
    it('every field the wallet reads the account and the vault by is the recorded field of that name', async () => {
      const recorded = walletReadFactsOf(facts);
      /* RED WHEN the build the wallet reads an account with puts a field it reads at a path a version in force does not. */
      for (const name of ACCOUNT_FIELDS_THE_WALLET_READS)
        expect(fieldPathOf(built.account, name), name).toBe(recorded[`account field ${name}`]);
      /* RED WHEN the vault ledger the wallet reads a vault through puts its account, or its count of fields, where a version in force does not. */
      const { shape, fields } = await compiledVaultLedgerShape();
      expect(shape.paths[fields.indexOf('account')]).toBe(recorded['vault field account']);
      expect(shape.slots.length).toBe(recorded['vault field count']);
    });

    it('the entry the wallet looks up in signerRoles is the recorded key', () => {
      const recorded = walletReadFactsOf(facts);
      /* RED WHEN the wallet looks for the company's label under a key a version in force never writes. */
      expect(COMPANY_LABEL_ENTRY).toBe(recorded['entry key companyLabelKey']);
    });
  }
);
