import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import { committeeInstallRefusals, parseAsk, REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import { authorityValueRefusals } from 'vaults-core/midnight/authority-replacement.js';
import { contractsOwingAChange } from 'vaults-core/midnight/committee-change.js';
import { heldStateFromTheStart } from 'vaults-core/midnight/held-from-the-start.js';
import type { AuthorityRead, OnChainAuthority } from 'vaults-core/midnight/ledger.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';
import { updateIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { committeeChangeRefusal } from 'vaults-web-shared/committee-change-on-device.js';
import { describe, expect, it } from 'vitest';

import { refusalForCommitteeChange, refusalForHandover } from '../wiring/deploy-and-handover-submission.js';

/* One rule decides which committee may be installed on a contract, and the wallet, the device and the service each ask it. */
/** A wallet's committee key: the x-only public key of a secret made of one repeated byte. */
const walletKey = (n: number): string => Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex');
const K1 = walletKey(1);
const K2 = walletKey(2);
const K9 = walletKey(9);
/** A wallet key whose first byte is zero. */
const LEADING_ZERO = walletKey(218);
/** Thirty-two bytes that name no point on the curve, which the chain refuses to build an authority with. */
const OFF_THE_CURVE = 'ff'.repeat(32);
const VAULT = 'ab'.repeat(32);
const ACCOUNT = 'c0'.repeat(32);
const LABEL = `co_${'c1'.repeat(32)}`;
const key = (value: string, tag = 'schnorr') => ({ tag, value });

interface Case {
  readonly name: string;
  readonly to: Committee;
  readonly installable: boolean;
  /** False for a committee no transaction can carry: the ledger refuses to build or read it. */
  readonly carried?: false;
}
const CASES: readonly Case[] = [
  { name: 'two keys at two', to: { committee: [key(K1), key(K2)], threshold: 2 }, installable: true },
  {
    name: 'several keys at a threshold of one',
    to: { committee: [key(K1), key(K2)], threshold: 1 },
    installable: true
  },
  { name: 'one key at one', to: { committee: [key(K1)], threshold: 1 }, installable: true },
  { name: 'a key listed twice', to: { committee: [key(K1), key(K1)], threshold: 2 }, installable: false },
  {
    name: 'a key listed twice in other case',
    to: { committee: [key(K1), key(K1.toUpperCase())], threshold: 1 },
    installable: false
  },
  { name: 'a threshold of zero', to: { committee: [key(K1), key(K2)], threshold: 0 }, installable: false },
  { name: 'a threshold above the keys', to: { committee: [key(K1), key(K2)], threshold: 3 }, installable: false },
  {
    name: 'a key of a kind the chain does not hold',
    to: { committee: [key(K1, 'eddsa'), key(K2)], threshold: 1 },
    installable: false,
    carried: false
  },
  {
    name: 'an ecdsa key, which no wallet derives',
    to: { committee: [key(`02${K1}`, 'ecdsa'), key(K2)], threshold: 1 },
    installable: false
  },
  /* Both name a point on the curve read as a number - a key whose first byte is zero, without it and with another - so only their length refuses them. */
  {
    name: 'a schnorr key of thirty-one bytes',
    to: { committee: [key(LEADING_ZERO.slice(2)), key(K2)], threshold: 1 },
    installable: false,
    carried: false
  },
  {
    name: 'a schnorr key of thirty-three bytes',
    to: { committee: [key(`00${K1}`), key(K2)], threshold: 1 },
    installable: false,
    carried: false
  },
  {
    name: 'a schnorr key that names no point on the curve',
    to: { committee: [key(OFF_THE_CURVE), key(K2)], threshold: 1 },
    installable: false,
    carried: false
  }
];

const held = (
  committee: readonly { tag: string; value: string }[],
  threshold: number,
  counter: bigint
): OnChainAuthority => ({
  committee: committee.map((k) => ({ ...k })),
  threshold,
  counter,
  shape: committee.length === 1 && threshold === 1 ? 'one-key' : 'committee',
  hasDuplicateMembers: false
});
const read = (address: string, a: OnChainAuthority): AuthorityRead => ({ state: 'read', address, authority: a });

/** A committee key as the ledger types one; a kind it does not hold is refused here, as its own type refuses it. */
const ledgerKey = ({ tag, value }: { tag: string; value: string }): L.SignatureVerifyingKey => {
  if (tag === 'schnorr' || tag === 'ecdsa') return { tag, value };
  throw new Error(`the ledger holds no key of kind ${tag}`);
};

/* A change of who holds `address`, as the service reads a stranger's transaction: one signed update, nothing else. */
const changeTx = (address: string, to: Committee, counter: bigint) =>
  updateIn(
    new L.MaintenanceUpdate(
      address,
      [
        new L.ReplaceAuthority(
          new L.ContractMaintenanceAuthority(to.committee.map(ledgerKey), to.threshold, counter + 1n)
        )
      ],
      counter
    ).addSignature(0n, { tag: 'schnorr', value: 'aa'.repeat(64) })
  );

const noDeploy = { buildDeploy: () => Promise.reject(new Error('no deploy is built here')) };

/* What each door answers, true when it would install (sign, build, pay for or fund) the committee. */
const doors: Record<string, (c: Case) => boolean | Promise<boolean>> = {
  'the one rule': (c) => committeeInstallRefusals(c.to.committee, c.to.threshold).length === 0,
  'the wallet, before it signs': (c) => {
    try {
      parseAsk(
        {
          schema: REQUEST_SCHEMA,
          kind: 'committee',
          requester: { name: 'Payroll', rdns: 'example.payroll' },
          purpose: 'p',
          nonce: 'n',
          expiresAt: 2_000,
          company: LABEL,
          account: ACCOUNT,
          to: c.to,
          contracts: [{ contract: 'vault', address: VAULT, counter: '4', now: { committee: [key(K1)], threshold: 1 } }]
        },
        'https://payroll.example',
        1_000
      );
      return true;
    } catch {
      return false;
    }
  },
  'the authority builder': (c) =>
    authorityValueRefusals(c.to.committee, c.to.threshold, { emptyCommitteeIsDeliberate: false }).length === 0,
  /* The one door every contract born held is built through: past the holders it needs a ledger, so any other failure means it built on. */
  'a contract built held from its first transaction': async (c) => {
    try {
      await heldStateFromTheStart(
        { ledger: L, runtimeState: ContractState, contracts: noDeploy, network: 'undeployed' },
        { compiled: null, zkConfig: NO_KEY_FILES, args: [], circuits: [], holders: c.to }
      );
      return true;
    } catch (e) {
      return !/this maintenance authority will not be built/u.test(String(e));
    }
  },
  'the service, listing the contracts owed a change': (c) =>
    contractsOwingAChange([{ contract: 'vault', read: read(VAULT, held([key(K9)], 1, 4n)), bornHeld: true }], c.to).owed
      .length === 1,
  'the device, before it asks the wallet': (c) => {
    /* The one asking is a super admin: their key is on the committee the account holds, which is the one to install. */
    const account = { committee: [...c.to.committee, key(K1)], threshold: c.to.threshold };
    return (
      committeeChangeRefusal(
        {
          company: ACCOUNT,
          label: LABEL,
          to: { committee: [...c.to.committee], threshold: c.to.threshold },
          why: null,
          notChangeable: [],
          contracts: [
            {
              contract: 'vault',
              address: VAULT,
              counter: '4',
              now: { committee: [key(K1)], threshold: 1 },
              signedIndexes: [],
              required: 1
            }
          ]
        },
        key(K1),
        { account, inProgress: { ...c.to, contracts: [] } }
      ) === null
    );
  }
};

/* The service's doors read a transaction, so they are asked only of a committee a transaction can carry. */
const serviceDoors: Record<string, (c: Case) => boolean> = {
  'the service, paying for a committee change': (c) =>
    refusalForCommitteeChange(changeTx(VAULT, c.to, 4n), {
      address: VAULT,
      to: c.to,
      onChain: held([key(K9)], 1, 4n),
      contract: 'vault'
    }) === null,
  'the service, paying for a handover': (c) =>
    refusalForHandover(changeTx(VAULT, c.to, 0n), {
      vault: VAULT,
      to: c.to,
      onChain: held([key(K9)], 1, 0n),
      contract: 'vault'
    }) === null
};

describe('ONE RULE FOR WHICH COMMITTEE MAY BE INSTALLED, AND EVERY DOOR ASKS IT', () => {
  for (const c of CASES) {
    it(`${c.installable ? 'installs' : 'refuses'} ${c.name} at every door`, async () => {
      /* RED WHEN: any door answers otherwise than the rule does: a wallet signs, a device asks, or the service builds,
       * pays for or funds a committee another door refuses, or refuses several keys at a threshold of one. */
      const asked = { ...doors, ...(c.carried === false ? {} : serviceDoors) };
      const said = await Promise.all(Object.entries(asked).map(async ([door, ask]) => [door, await ask(c)] as const));
      const wrong = said.filter(([, installs]) => installs !== c.installable).map(([door]) => door);
      expect(wrong, `the doors that answer otherwise than ${c.installable ? 'installs' : 'refuses'}`).toEqual([]);
    });
  }

  it('the chain carries none of the committees only the wallet and the device can be handed', () => {
    /* RED WHEN: the ledger builds or reads a committee the service's doors are no longer asked about. */
    const built = CASES.filter((c) => c.carried === false).filter((c) => {
      try {
        changeTx(VAULT, c.to, 4n);
        return true;
      } catch {
        return false;
      }
    });
    expect(built.map((c) => c.name)).toEqual([]);
  });

  it('refuses with a sentence naming the fix, never a thrown error, when a key is not a pair of strings', () => {
    /* A committee as the wire can carry it, one key's digits a number. */
    const malformed: Committee = JSON.parse(
      `{"committee":[{"tag":"schnorr","value":7},{"tag":"schnorr","value":"${K2}"}],"threshold":1}`
    );
    /* RED WHEN: the ledger builds a key whose digits are a number, which the service's doors are not asked about. */
    expect(() => changeTx(VAULT, malformed, 4n)).toThrow();
    /* RED WHEN: the rule throws on what it is handed rather than naming what is wrong and what resolves it. */
    expect(committeeInstallRefusals(malformed.committee, malformed.threshold).map((r) => r.why)).toEqual([
      expect.stringMatching(
        /^key 1 is not a schnorr key a wallet derives.*Name it by the key its holder's wallet gives\.$/
      )
    ]);
    expect(committeeInstallRefusals('not a list', 1).map((r) => r.code)).toEqual([
      'malformed-committee-key',
      'committee-emptied',
      'threshold-above-committee'
    ]);
  });
});
