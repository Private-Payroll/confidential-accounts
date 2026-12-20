import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { seatBarOf, signRecordsKey } from 'midnight-identity/profile/records-key';
import { describe, expect, it } from 'vitest';

import { type Hex, newWrappingKeypair, toHex } from '../../../src/core/crypto.js';
import type { RosterVaultKeys } from '../../../src/core/vault-keys.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { openNonceSecrets } from '../../../src/midnight/company-nonce-secret.js';
import { sealSecretCopy } from '../../../src/midnight/on-chain-seal.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import { READER_REFUSAL } from '../../../src/midnight/secret-readers.js';
import { MemorySealedPoolStore } from '../../../src/midnight/vault-pool.js';
import { type ASeat, aSeat } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom, companyLabelFrom } from '../../../src/testing/branded-ids.js';
import { seatOpenedFor } from '../../../src/testing/directory-seats.js';
import { proposalsKeptInATest } from './a-vaults-start-proposals.test-support.js';
import { createCompanyVault } from './vault-created-and-started.js';
import { type VaultChainView } from './vault-doors.js';
import { builder as unansweredWorker, pacing, sealingKeysOf } from './vault-operation.test-support.js';
import { secretRunStandIn } from './vault-secret-run.test-support.js';
import { type ServedVaultChain, type VaultService } from './vault-service.js';
import { VaultStartOwed } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/** What a chain read says in this test: the device's view, the service's answer and the knob the worker stand-in turns into `started`. */
type TestView = VaultChainView & ServedVaultChain & { readonly started?: boolean };

/* The press that starts a vault checks every reader of its first secret before it raises or approves the run, and this signer's own copy opens.
   The worker hands back the run each test chooses, so a check that let a run through is seen as the worker being asked for a governed call. */
const VAULT = 'ab'.repeat(32);
const ACCOUNT = accountAddressFrom('c0'.repeat(32));
const CO = companyLabelFrom(`co_${'c1'.repeat(32)}`);
const signer = (n: number, name: string) => {
  const identity = identityFromSecret(new Uint8Array(32).fill(n));
  const companyKey = new Uint8Array(32).fill(n + 100);
  const committeeKey = committeeKeyFor(identity, CO) as { tag: string; value: string };
  /* The seat as a seating device makes it: its leaf commits to this wallet key, and its opening shows that. */
  const { seat, opening } = seatOpenedFor(committeeKey, n);
  const statement = signRecordsKey(identity, CO, ACCOUNT, companyKey, seat);
  const entry: RosterVaultKeys = {
    signerId: name.toLowerCase(),
    userId: name.toLowerCase(),
    name,
    filingKey: '00'.repeat(32),
    keys: {
      committeeKey,
      recordsKey: statement.recordsKey,
      recordsKeyStatement: statement.signature,
      recordsKeySeat: statement.seat
    }
  };
  return { companyKey, committeeKey, recordsKey: statement.recordsKey, entry, seat, opening };
};
const ada = signer(1, 'Ada');
const bo = signer(2, 'Bo');
/* Each seat with the sealing key it published on the account; Dee took Bo's place, and the service's seat holds none. */
const A = aSeat(1, ada.seat);
const B = aSeat(2, bo.seat);
const D = aSeat(3, 'de'.repeat(32));
const theServices = aSeat(0x5e);

/** One press, with the copies the run would write, and the roster and chain as given. The service names no reader. */
const press = async (o: {
  copies: (secret: string) => { reader: string; parts: string[] }[];
  roster?: RosterVaultKeys[];
  /** The seats the account holds now, as the wallet read them, when not Ada's and Bo's. */
  seats?: string[];
  /** The committee the signer's wallet reads holding the vault, when it is not the account's. The service always reports the account's. */
  vaultHeldBy?: { tag: string; value: string }[];
  /** The run already raised and approved on the chain, so the press goes on to set the secret. */
  approved?: boolean;
  /** The seats the wallet reads on its nth read, counted from one, when they change during the press. */
  seatsOnRead?: (n: number) => string[];
  /** Seats that published a sealing key on the account besides Ada's, Bo's and Dee's. */
  alsoPublished?: ASeat[];
}) => {
  let reads = 0;
  const asked: string[] = [];
  const committee = [ada.committeeKey, bo.committeeKey];
  const view: TestView = {
    vault: VAULT,
    onChain: true,
    heldByCommittee: true,
    notes: [],
    everCreated: [],
    committee: { committee, threshold: 2 },
    authority: { committee, threshold: 2, counter: '1', shape: 'committee' },
    /* What the service would say of the vault; nothing in a start asks it - the vault is read on the device (`vaultOnChain` below). */
    deployed: 'D'
  };
  const stores = new Map<WireRecord, MemorySealedPoolStore>();
  const records = (r: WireRecord) => stores.get(r) ?? stores.set(r, new MemorySealedPoolStore()).get(r)!;
  const wrapping = newWrappingKeypair();
  const me = { signerId: A.seat, wrappingSecret: wrapping.secret, companyKey: ada.companyKey, ownCopy: A.open };
  const service: VaultService = {
    deploy: async () => {
      throw new Error('not deployed here');
    },
    handover: async () => {
      throw new Error('not handed over here');
    },
    chain: async () => view,
    deposit: async () => {
      throw new Error('no deposit');
    },
    payoutState: async () => {
      throw new Error('a start never asks the service for its block');
    },
    payout: async () => {
      throw new Error('no payout');
    },
    merge: async () => {
      throw new Error('no merge');
    },
    payoutPublicly: async () => {
      throw new Error('no payout');
    },
    startAccountCall: async () => {
      asked.push('sent a step');
      return { txRef: 't' };
    },
    startSecret: async () => {
      asked.push('sent the secret');
      return { txRef: 't' };
    },
    startCopy: async () => {
      asked.push('sent a copy');
      return { txRef: 't' };
    }
  };
  const filedSecret = async (): Promise<string> => {
    const opened = openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, A);
    return opened.secrets[opened.secrets.length - 1]!;
  };
  const builder: VaultBuilderClient = {
    ...unansweredWorker([]),
    startStanding: async (i: { secret?: string }) => ({
      standing: {
        adopted: true,
        removals: 0,
        adoption: {
          proposal: 'a1'.repeat(32),
          payload: 'a2'.repeat(32),
          named: 'a3'.repeat(32),
          salt: 'a4'.repeat(32),
          open: false,
          approvals: 1,
          needed: 1,
          stale: false
        },
        ...(i.secret === undefined
          ? {}
          : {
              secret: {
                set: false,
                another: false,
                held: '00'.repeat(32),
                landed: [],
                rootIsThisRuns: true,
                written: [],
                started: false,
                run:
                  o.approved === true
                    ? {
                        proposal: 'b1'.repeat(32),
                        payload: 'b2'.repeat(32),
                        named: 'b3'.repeat(32),
                        salt: 'b4'.repeat(32),
                        open: true,
                        inWindow: true,
                        beforeARemoval: false,
                        approvals: 2,
                        needed: 2,
                        stale: false,
                        approvedHere: false,
                        opensAt: '0',
                        closesAt: '9'
                      }
                    : null,
                raise: {
                  proposal: 'b1'.repeat(32),
                  payload: 'b2'.repeat(32),
                  named: 'b3'.repeat(32),
                  salt: 'b4'.repeat(32),
                  opensAt: '0',
                  closesAt: '9'
                }
              }
            })
      },
      ...(i.secret === undefined
        ? {}
        : {
            run: secretRunStandIn({
              root: 'r',
              payees: '0',
              asset: '00'.repeat(32),
              copies: o.copies(await filedSecret()).map((c) => ({ ...c, path: [] }))
            })
          })
    }),
    vaultAsDeployed: async () => ({ refusal: null }),
    /*
     * The vault as this device's worker reads it at the wallet's indexer: held by the account's committee, pinned to the
     * account, empty, and with the circuits of both this app's.
     */
    vaultOnChain: async () => ({
      onChain: true,
      state: 'QUJD',
      notes: [],
      notesFromThisBuild: true,
      retired: false,
      everCreated: [],
      authority: { committee, threshold: 2 },
      account: ACCOUNT,
      started: false,
      circuits: null,
      accountCircuits: null
    }),
    /* The sealing key each seat published on the account, as the worker reads the account's state. */
    sealingKeys: sealingKeysOf(A, B, D, theServices, ...(o.alsoPublished ?? [])),
    /* One block's view of the vault and the account, read here at the wallet's indexer. */
    chainAtOneBlock: async () => ({
      blockHash: 'B',
      vaultState: 'V',
      zswapState: 'Z',
      parameters: 'P',
      accountState: 'A'
    }),
    governedCall: async () => {
      asked.push('asked to raise or approve');
      throw new Error('stop here');
    },
    setNonceSecret: async () => {
      asked.push('built the set');
      throw new Error('stop here');
    }
  };
  const result = await createCompanyVault(
    {
      ...pacing,
      account: ACCOUNT,
      service,
      builder,
      indexer: async () => ({
        indexerUri: 'https://indexer.example/api/v3/graphql',
        indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
      }),
      onChain: async (v: string) => ({
        /* The account held by the company's committee, which the vault was born held by. */
        holders: {
          committee,
          threshold: 2,
          seats: [],
          approvals: 1,
          vaultThresholds: [],
          policyBar: null,
          seatBar: seatBarOf(1, null),
          adoptedVaults: [v],
          founding: '4a'.repeat(32),
          foundingCommittee: [{ tag: 'schnorr', value: '11'.repeat(32) }]
        }
      }),
      me,
      myRecordsKey: ada.recordsKey,
      records,
      signers: async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }],
      material: { signingSecret: '11'.repeat(32), blinding: '22'.repeat(32), scope: '33'.repeat(32) },
      /* Where the run would be written down: Ada's seat may raise it. */
      proposals: proposalsKeptInATest({ signingSecret: '11'.repeat(32) }).doors,
      secretReaders: {
        company: CO,
        /* Who holds the account and the vault, as Ada's own wallet read them for this check: the vault read off the vault itself. */
        read: async () => ({
          committee,
          threshold: 2,
          seats: o.seatsOnRead?.(++reads) ?? o.seats ?? [ada.seat, bo.seat],
          vault: { vault: VAULT, account: ACCOUNT, committee: o.vaultHeldBy ?? committee, threshold: 2 }
        }),
        roster: async () => o.roster ?? [ada.entry, bo.entry]
      }
    },
    VAULT
  ).catch((e: unknown) => e);
  return { result, asked, records };
};

/** Why a press stopped, when it stopped for a reason of its own. */
const stoppedAtOf = (result: unknown): unknown => (result instanceof VaultStartOwed ? result.stoppedAt : undefined);

const copyFor =
  (reader: ASeat, vault = VAULT) =>
  (secret: string) => ({
    reader: reader.seat,
    parts: sealSecretCopy({
      vault: vault as Hex,
      secret: secret as Hex,
      reader: reader.seat as Hex,
      sealingKey: reader.sealingKey
    }).map((p) => toHex(p))
  });
const run =
  (...readers: ASeat[]) =>
  (secret: string) =>
    readers.map((r) => copyFor(r)(secret));

describe('A SECRET RUN IS CHECKED, READER BY READER, BEFORE THIS DEVICE RAISES OR APPROVES IT', () => {
  it("a run sealed to exactly the company's seats goes on to be raised", async () => {
    const { result, asked } = await press({ copies: run(A, B) });
    /* The positive control: everything checked out, so the press asked the worker to raise the run. */
    expect(asked).toEqual(['asked to raise or approve']);
    expect(result).toBeInstanceOf(VaultStartOwed);
  });

  it('A SEAT THE ACCOUNT DOES NOT HOLD IS REFUSED AS A READER BEFORE ANYTHING IS RAISED OR APPROVED', async () => {
    const { result, asked } = await press({ copies: run(A, theServices) });
    /* RED WHEN: the readers checked are not the copies the run itself would write. */
    expect(asked).toEqual([]);
    expect(result).toBeInstanceOf(VaultStartOwed);
    expect(messageOf(result)).toMatch(/no signer of this company signed for/);
    expect(stoppedAtOf(result)).toBe(READER_REFUSAL.readerNotASigner);
  });

  it('A VAULT IS CREATED WHILE ONE SEAT IS NOT BELIEVED AND HAS NO SEALING KEY: ITS FIRST SECRET IS SEALED TO EVERY SEAT WITH ONE', async () => {
    /* Cy holds a seat on the account, is named by no roster entry and has published no sealing key. */
    const cy = aSeat(9, '99'.repeat(32));
    const seats = [ada.seat, bo.seat, cy.seat];
    const { asked, records } = await press({ copies: run(A, B), seats });
    // RED WHEN: creation waits on a seat with no sealing key, so a company with a signer not yet set up has no vault
    expect(asked).toEqual(['asked to raise or approve']);
    const filed = openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, B);
    // RED WHEN: the first secret is filed to fewer seats than published a key, or to one that published none
    expect([...filed.readers].sort()).toEqual([A.seat, B.seat].sort());
    const sealedToCy = await press({ copies: run(A, B, cy), seats });
    // RED WHEN: a run sealing a copy to a seat that published no key passes, so a key no signer published reads the secret
    expect(sealedToCy.asked).toEqual([]);
    expect(stoppedAtOf(sealedToCy.result)).toBe(READER_REFUSAL.readerNotASigner);
  });

  it('A SEAT THAT PUBLISHED A KEY THE SEAL CANNOT USE IS PASSED OVER: THE VAULT IS CREATED AND ITS FIRST SECRET SEALED TO THE OTHERS', async () => {
    const cy = { ...aSeat(9, '99'.repeat(32)), sealingKey: new Uint8Array(A.sealingKey.length).fill(0xff) };
    const seats = [ada.seat, bo.seat, cy.seat];
    const { asked, records } = await press({ copies: run(A, B), seats, alsoPublished: [cy] });
    // RED WHEN: a malformed key on the chain makes its seat a reader, so no copy can be sealed and no vault is created
    expect(asked).toEqual(['asked to raise or approve']);
    const filed = openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, B);
    expect([...filed.readers].sort()).toEqual([A.seat, B.seat].sort());
  });

  it("A ROSTER THE SERVICE REWROTE CHANGES NO READER: EACH SEAT'S KEY IS READ FROM THE ACCOUNT", async () => {
    const rewritten = { ...bo.entry, keys: { ...bo.entry.keys!, recordsKey: toHex(theServices.sealingKey) } };
    const { asked, records } = await press({ copies: run(A, B), roster: [ada.entry, rewritten] });
    expect(asked).toEqual(['asked to raise or approve']);
    /* RED WHEN: a key the roster names is taken as a reader's, so Bo's copy of the filed secret does not open with his. */
    expect(openNonceSecrets((await records('nonce-secret').get(VAULT))!, VAULT, B).secrets).toHaveLength(1);
  });

  it('a run that leaves a signer out is refused, naming them', async () => {
    const { result, asked } = await press({ copies: run(A) });
    expect(asked).toEqual([]);
    expect(messageOf(result)).toMatch(/would not be sealed to Bo/);
  });

  it('A SIGNER WHOSE OWN COPY DOES NOT OPEN IS TOLD SO, and nothing is raised', async () => {
    /* Every reader checks out; this signer's own copy in the run is sealed for another vault. */
    const wrongVault = (secret: string) => [copyFor(A, 'cd'.repeat(32))(secret), copyFor(B)(secret)];
    const { result, asked } = await press({ copies: wrongVault });
    /* RED WHEN: this device approves a run whose copy for it does not open with its own key. */
    expect(asked).toEqual([]);
    expect(messageOf(result)).toMatch(/does not open with the key your own recovery words give/);
  });

  it("WHICH COMMITTEE THE SIGNER'S OWN WALLET READS HOLDING THE VAULT IS NOT THE READERS' CHECK: IT IS THE SUPER ADMINS' OWN SYSTEM", async () => {
    const temporary = { tag: 'schnorr', value: '77'.repeat(32) };
    const held = await press({ copies: run(A, B), vaultHeldBy: [ada.committeeKey, temporary] });
    const asTheAccount = await press({ copies: run(A, B) });
    /* RED WHEN: the reader check reads the vault's committee and stops a run its readers check out for. */
    expect(stoppedAtOf(held.result)).toBeUndefined();
    expect(asTheAccount.asked.length).toBeGreaterThan(0);
    expect(held.asked).toEqual(asTheAccount.asked);
  });

  it('A SIGNER REPLACED AT THE SAME COUNT IS REFUSED AS A READER, AND NOTHING IS RAISED', async () => {
    /* Bo was replaced by Dee; the committee still lists Ada and Bo, and the run still seals a copy to Bo. */
    const { result, asked } = await press({ copies: run(A, B), seats: [ada.seat, D.seat] });
    /* RED WHEN: the device counts seats and does not hold each reader to the seats the account holds now. */
    expect(asked).toEqual([]);
    expect(stoppedAtOf(result)).toBe(READER_REFUSAL.readerNotASigner);
  });

  it('a signer who has left is refused as a reader, whatever the committee still lists', async () => {
    const { result, asked } = await press({ copies: run(A, B), seats: [ada.seat] });
    /* RED WHEN: a reader is held to the committee rather than to the seats the account holds now. */
    expect(asked).toEqual([]);
    expect(stoppedAtOf(result)).toBe(READER_REFUSAL.readerNotASigner);
  });
});

describe('THE READERS ARE READ AGAIN RIGHT BEFORE THE SECRET IS SET, NOT ONLY BEFORE THE RUN WAS RAISED', () => {
  it('an approved run whose readers still check out goes on to set the secret', async () => {
    const { asked } = await press({ copies: run(A, B), approved: true });
    /* The positive control: every read checked out, so the press built the set. */
    expect(asked).toEqual(['built the set']);
  });

  it('A SIGNER WHO LEFT AFTER THE RUN WAS CHECKED IS CAUGHT BY THE READ RIGHT BEFORE THE SET, AND NOTHING IS SET', async () => {
    const { result, asked } = await press({
      copies: run(A, B),
      approved: true,
      /* Bo is seated for every read until the run's copies are checked; he has left by the read before the set. */
      seatsOnRead: (n) => (n <= 4 ? [ada.seat, bo.seat] : [ada.seat, D.seat])
    });
    /* RED WHEN: the check before the set is skipped, so a secret is set for a reader who has left. */
    expect(asked).toEqual([]);
    expect(stoppedAtOf(result)).toBe(READER_REFUSAL.readerNotASigner);
  });
});
