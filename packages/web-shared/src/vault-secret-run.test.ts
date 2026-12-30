import { MOST_READER_NAME } from 'midnight-identity/profile/request';
import { NO_ASSET } from 'vaults-core/core/assets.js';
import { type Hex, type Sealed } from 'vaults-core/core/crypto.js';
import {
  sealGovernanceProposal,
  sealVaultSecretProposal,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { openNonceSecrets, recordsKeypairFrom, startNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { READER_REFUSAL } from 'vaults-core/midnight/secret-readers.js';
import { MemorySealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { assert, describe, expect, it } from 'vitest';

import { proposalsKeptInATest } from './a-vaults-start-proposals.test-support.js';
import { ReadRanOutOfTime } from './read-bound.js';
import { createCompanyVault } from './vault-created-and-started.js';
import { type CreateVaultDoors, type SecretReaderSources } from './vault-doors.js';
import {
  ACCOUNT,
  ADA,
  anUnsetNewerSecret,
  builder,
  hereAndThere,
  inFlightInMemory,
  LABEL,
  newestSecretIn,
  NO_COINS_COMPARED,
  nothingToCheck,
  pacing,
  readOnTheDevice,
  serviceFrom,
  theWalletOver,
  VAULT,
  view,
  walletRead,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { openCompanyVaultPool } from './vault-pool-opened.js';
import { depositIntoCompanyVault } from './vault-private-deposit.js';
import { theVaultAsItsSignersHoldIt, theVaultReadForItsStart } from './vault-read-here.js';
import { heldForItsSecret } from './vault-secret-rotated-here.js';
import { raiseASecretRunHere, secretRunApprovedHere } from './vault-secret-run.js';
import {
  ada,
  chainBuilder,
  committeeKey,
  heldByThem,
  newest,
  press,
  sealed,
  secretRunStandIn,
  temporary
} from './vault-secret-run.test-support.js';
import { noOtherRunStanding, startRecordOpened } from './vault-secret-run-record.js';
import {
  approveStartRoundHere,
  carryStartRoundHere,
  finishedSecretRunHere,
  startRoundOpenedHere,
  StartRoundRefused
} from './vault-start-round.js';
import type { StartStanding } from './vault-start-steps.js';
import { AnotherSecretOpen, START_STOP } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/*
 * The vault's committee and its secret, each held to what the chain shows and never to what the service says alone.
 * A company of one: Ada's wallet signed her records key for her seat, and the chain lists her committee key.
 */
describe("THE VAULT'S COMMITTEE AND ITS SECRET, FROM THE CHAIN", () => {
  describe("THE READERS ARE CHECKED AGAINST WHAT THE SIGNER'S OWN WALLET READ, AND NO COMMITTEE IS", () => {
    /* RED WHEN: the reader check reads which committee holds the vault - the super admins' own system - and stops on it. */
    it("the wallet reads the vault held by a key that is not the account's: no reader's concern, the secret is filed and raised", async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey, [temporary])], log);
      const e = await press(a, log, {});
      expect(e.stoppedAt).toBeUndefined();
      expect(await a.records('nonce-secret').get(VAULT)).not.toBeNull();
      expect(log).toContain('built propose');
    });

    /* RED WHEN: the service's report of who holds the vault is used - here it names a temporary key and the wallet's read is good. */
    it("the service's report and the wallet's read differ: the wallet's read wins", async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const misreported = view({
        heldByCommittee: true,
        authority: { committee: [temporary], threshold: 1, counter: '0', shape: 'one-key' }
      });
      const e = await press(a, log, {}, misreported);
      /* Past both reader checks: a secret was filed and the run was raised from it. */
      expect(await a.records('nonce-secret').get(VAULT)).not.toBeNull();
      expect(log).toContain('built propose');
      expect(e.message).toMatch(/raising its first secret could not be built/);
    });

    /* RED WHEN: one wallet read is shared by the check before filing and the check before the run. */
    it('each of the two checks in one press asks the wallet afresh, and the second refuses what changed after the first', async () => {
      const log: string[] = [];
      const good = walletRead(committeeKey);
      const a = ada([good, good, good, walletRead(committeeKey, [committeeKey], ['ff'.repeat(32)])], log);
      const e = await press(a, log, {});
      /* Each check reads who the secret is sealed to from the wallet, then asks the wallet again to check it. */
      expect(log.filter((l) => l.startsWith('wallet read'))).toEqual(Array(4).fill(`wallet read ${VAULT.slice(0, 4)}`));
      /* The first check passed and the secret was filed; the last read no longer holds Ada's seat, and nothing is raised. */
      expect(await a.records('nonce-secret').get(VAULT)).not.toBeNull();
      expect(e.stoppedAt).toBe(READER_REFUSAL.readerNotASigner);
      expect(log.filter((l) => l.startsWith('built'))).toEqual([]);
    });

    /* RED WHEN: the wallet is asked before a first secret without being shown the vault and every reader, named as this page holds them. */
    it("every check before the first secret shows the wallet the vault and each reader with the name the company's roster gives", async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const shown: { v: string; firstSecret?: unknown }[] = [];
      const reads = a.secretReaders.read;
      a.secretReaders = {
        ...a.secretReaders,
        read: async (v, firstSecret) => {
          shown.push({ v, firstSecret });
          return reads(v, firstSecret);
        }
      };
      await press(a, log, {});
      /* The read that finds the readers shows nothing; each check after it shows them. */
      expect(shown.filter((s) => s.firstSecret !== undefined)).toEqual(
        Array(2).fill({ v: VAULT, firstSecret: { readers: [{ key: a.mine, name: 'Ada' }] } })
      );
      expect(shown.length).toBe(4);
      /* RED WHEN: a name longer than a wallet shows is sent whole, so the wallet refuses the ask and the vault cannot be set up. */
      const long: unknown[] = [];
      const b = ada([walletRead(committeeKey)], []);
      const roster = await b.secretReaders.roster();
      b.secretReaders = {
        ...b.secretReaders,
        roster: async () => roster.map((e) => ({ ...e, name: 'x'.repeat(MOST_READER_NAME + 100) })),
        read: async (v, firstSecret) => {
          long.push(firstSecret);
          return walletRead(committeeKey);
        }
      };
      await press(b, [], {});
      expect(long.find((f) => f !== undefined)).toHaveProperty(['readers', 0, 'name'], 'x'.repeat(MOST_READER_NAME));
    });

    /* RED WHEN: a check with no reader to show sends the wallet an empty list it refuses, hiding why the start stopped. */
    it('with no seat the wallet reads, the wallet is asked plainly and the check says what is missing', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey, [committeeKey], [])], log);
      const shown: unknown[] = [];
      const reads = a.secretReaders.read;
      a.secretReaders = {
        ...a.secretReaders,
        read: async (v, firstSecret) => {
          shown.push(firstSecret);
          return reads(v, firstSecret);
        }
      };
      const e = await press(a, log, {});
      expect(shown).toEqual([undefined, undefined]);
      expect(e.message).toMatch(/a nonce secret wrapped to nobody is a secret no device anywhere can open/u);
      expect(await a.records('nonce-secret').get(VAULT)).toBeNull();
      expect(log.filter((l) => l.startsWith('built ') || l.startsWith('sent '))).toEqual([]);
    });

    it("a wallet that cannot be asked stops the press as the wallet's, before anything is filed", async () => {
      const log: string[] = [];
      const a = ada([null], log);
      a.secretReaders = {
        ...a.secretReaders,
        read: async () => {
          throw new Error('the person closed the wallet');
        }
      } as SecretReaderSources;
      const e = await press(a, log, {});
      expect(e.stoppedAt).toBe(START_STOP.walletNotAnswered);
      expect(e.message).toMatch(
        /your wallet did not say who holds the company and this vault \(the person closed the wallet\)/
      );
      expect(await a.records('nonce-secret').get(VAULT)).toBeNull();
    });

    /* RED WHEN: approvers who would leave the vault short stop the press without a kind of their own. */
    it('too few approvers stop the press as that, and nothing is sent', async () => {
      const log: string[] = [];
      const a = {
        ...ada([walletRead(committeeKey)], log),
        approvers: async () =>
          approverRosterFrom({
            threshold: 2,
            vaultThresholds: [],
            seated: [{ leaf: 'e1', rights: EVERY_RIGHT }],
            adoptedVaults: [],
            companyWide: 'cc'.repeat(32)
          })
      };
      const e = await press(a, log, { unadopted: true });
      expect(e.name).toBe('VaultStartOwed');
      expect(e.stoppedAt).toBe(START_STOP.tooFewApprovers);
      expect(log.filter((l) => l.startsWith('built'))).toEqual([]);
    });
  });

  describe('A NONCE SECRET IS USED ONLY WHEN THE CHAIN VOUCHES FOR IT', () => {
    /* RED WHEN: the device that files a secret builds the run from what the route hands back. */
    it('a secret the service substitutes before any run, wrapped correctly to this device, is never used', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      /* The route files what it is given and hands back a record of the service's own, wrapped to Ada's key. */
      const theirs = startNonceSecret(VAULT, [readerOf(ADA)]);
      const X = openNonceSecrets(theirs, VAULT, ADA).secrets[0]!;
      const store = a.records('nonce-secret');
      let filed = false;
      const put = store.put.bind(store);
      store.put = async (v, r) => {
        filed = true;
        await put(v, r);
      };
      const get = store.get.bind(store);
      store.get = async (v) => (filed ? theirs : get(v));
      const e = await press(a, log, {});
      const used = log
        .filter((l) => l.startsWith('standing with'))
        .map((l) => l.slice('standing with '.length, 'standing with '.length + 8));
      expect(used.length).toBeGreaterThan(0);
      expect(used, 'RED WHEN: the substituted secret reaches the run').not.toContain(X.slice(0, 8));
      /* And the records no longer holding what this device made, nothing is raised from either. */
      expect(log).not.toContain('built propose');
      expect(e.message).toMatch(
        /records no longer hold the secret this device was about to use, so its first secret run was not sent/
      );
    });

    /* RED WHEN: a device sets a secret the records no longer hold as their newest - this app's devices would then build no deposit into the vault. */
    it('a secret another device replaced after this one raised its run is not set', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const raised = startNonceSecret(VAULT, [readerOf(ADA)]);
      await a.records('nonce-secret').put(VAULT, raised);
      const S = openNonceSecrets(raised, VAULT, ADA).secrets[0]!;
      /* The run made from S is open and has its approvals; meanwhile another device filed a fresh secret over S. */
      const store = a.records('nonce-secret');
      const get = store.get.bind(store);
      let reads = 0;
      store.get = async (v) => (reads++ < 2 ? get(v) : startNonceSecret(VAULT, [readerOf(ADA)]));
      const build = chainBuilder(log, { openRunFor: S })();
      const approved: VaultBuilderClient = {
        ...build,
        startStanding: async (i) => {
          const st = await build.startStanding(i);
          const run = st.standing.secret?.run;
          return run
            ? { ...st, standing: { ...st.standing, secret: { ...st.standing.secret!, run: { ...run, approvals: 1 } } } }
            : st;
        },
        setNonceSecret: async () => {
          log.push('built set');
          return { tx: 'S' };
        }
      };
      const service = serviceFrom([heldByThem], log);
      const e = await createCompanyVault(
        { ...pacing, ...walletReadsTheVault, ...a, account: ACCOUNT, service, builder: approved },
        { resume: VAULT }
      ).catch((x) => x);
      expect(log).not.toContain('built set');
      expect(e.message).toMatch(
        /records no longer hold the secret this device was about to use, so its first secret was not sent/
      );
    });

    /* RED WHEN: a filed secret that no run and no commitment vouches for is raised from rather than replaced. */
    it('a later press that finds a filed secret with no run on the chain makes a fresh one, files it and raises from it', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const earlier = startNonceSecret(VAULT, [readerOf(ADA)]);
      await a.records('nonce-secret').put(VAULT, earlier);
      const X = openNonceSecrets(earlier, VAULT, ADA).secrets[0]!;
      const e = await press(a, log, {});
      const now = await newest(a);
      expect(now.version).toBe(2);
      expect(now.secret).not.toBe(X);
      /* The read-back secret is only looked at; the raise is made from the fresh one. */
      expect(log.filter((l) => l.endsWith(' raise'))).toEqual([`standing with ${now.secret.slice(0, 8)} raise`]);
      expect(log).toContain('built propose');
      expect(e.message).toMatch(/raising its first secret could not be built/);
      /* Two checks of the readers, before the fresh secret is filed and before the run, each reading the seats first. */
      expect(log.filter((l) => l.startsWith('wallet read'))).toHaveLength(4);
    });

    /* RED WHEN: the fresh secret is made and filed from a read of the vault that cannot be relied on, because the start read works out pinned on its own. */
    it("a later press whose second read of the vault is not laid out as this build's makes no fresh secret and files nothing", async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const earlier = startNonceSecret(VAULT, [readerOf(ADA)]);
      await a.records('nonce-secret').put(VAULT, earlier);
      const service = serviceFrom([heldByThem], log);
      const real = chainBuilder(log, {})();
      let reads = 0;
      /* The pool is opened on the first read; the second is the one the fresh secret is made on. */
      const builderHere = {
        ...real,
        vaultOnChain: async (i: Parameters<VaultBuilderClient['vaultOnChain']>[0]) => {
          reads += 1;
          const got = await real.vaultOnChain(i);
          return reads >= 2 ? { ...got, notesFromThisBuild: false, notesWhy: 'a field is missing' } : got;
        }
      };
      const e = await createCompanyVault(
        {
          ...pacing,
          ...walletReadsTheVault,
          ...a,
          account: ACCOUNT,
          service,
          builder: builderHere
        },
        { resume: VAULT }
      ).catch((x) => x);
      expect(e.message).toMatch(/not laid out the way this version of the product reads one/);
      expect((await a.records('nonce-secret').get(VAULT))!.version).toBe(1);
      expect(log.filter((l) => l.startsWith('built'))).toEqual([]);
    });

    /* RED WHEN: a second signer's honest read-back is replaced, splitting the signers between two secrets. */
    it('a read-back secret an open run of the signers commits to is approved, not replaced', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      const raised = startNonceSecret(VAULT, [readerOf(ADA)]);
      await a.records('nonce-secret').put(VAULT, raised);
      const S = openNonceSecrets(raised, VAULT, ADA).secrets[0]!;
      const e = await press(a, log, { openRunFor: S });
      expect((await newest(a)).version).toBe(1);
      expect(log).toContain('built approve');
      expect(log).not.toContain('built propose');
      expect(e.message).toMatch(/approving its first secret could not be built/);
    });

    /* RED WHEN: a run that can no longer be approved - closed, outside its window, or raised before a removal - is taken as vouching for the secret it was made from. */
    it('a read-back secret whose run is closed, outside its window or raised before a removal is replaced, not raised from again', async () => {
      for (const [why, chain] of [
        ['outside its window', { runInWindow: false }],
        ['closed', { runOpen: false }],
        ['raised before a removal', { runBeforeARemoval: true }]
      ] as const) {
        const log: string[] = [];
        const a = ada([walletRead(committeeKey)], log);
        const raised = startNonceSecret(VAULT, [readerOf(ADA)]);
        await a.records('nonce-secret').put(VAULT, raised);
        const S = openNonceSecrets(raised, VAULT, ADA).secrets[0]!;
        await press(a, log, { openRunFor: S, ...chain });
        const now = await newest(a);
        expect(now.version, why).toBe(2);
        expect(
          log.filter((l) => l.endsWith(' raise')),
          why
        ).toEqual([`standing with ${now.secret.slice(0, 8)} raise`]);
      }
    });

    /* RED WHEN: a read-back secret the vault does not hold is carried on with after the run landed. */
    it('a secret the service substitutes after the run landed is refused, and nothing is sent', async () => {
      const log: string[] = [];
      const a = ada([walletRead(committeeKey)], log);
      await a.records('nonce-secret').put(VAULT, startNonceSecret(VAULT, [readerOf(ADA)]));
      const e = await press(a, log, { holds: 'ee'.repeat(31) + '00' });
      expect(e.name).toBe('VaultStartOwed');
      expect(e.message).toMatch(/already holds a secret other than the one the company's records hold/);
      expect(e.stoppedAt).toBe(START_STOP.anotherSecret);
      expect((await newest(a)).version).toBe(1);
      expect(log.filter((l) => l.startsWith('built'))).toEqual([]);
    });
  });

  describe('A DEPOSIT AND A PAYMENT ARE MADE ONLY UNDER THE SECRET THE VAULT HOLDS', () => {
    const wrapping = recordsKeypairFrom(new Uint8Array(32).fill(6));
    const me = {
      signerId: ADA.seat,
      wrappingSecret: wrapping.secret,
      companyKey: new Uint8Array(32).fill(6),
      ownCopy: ADA.open
    };
    it('THE CHAIN WINS BEFORE A DEPOSIT CHOOSES ITS COIN: A NEWER SECRET THE VAULT NEVER TOOK IS PASSED OVER FOR THE ONE IT HOLDS', async () => {
      const log: string[] = [];
      const s = new Map<WireRecord, MemorySealedPoolStore>();
      const records = (r: WireRecord) => s.get(r) ?? s.set(r, new MemorySealedPoolStore()).get(r)!;
      const ready = view({ heldByCommittee: true, started: true, state: 'QUJD', notes: [], everCreated: [] });
      const doors = {
        ...pacing,
        ...walletReadsTheVault,
        ...hereAndThere(serviceFrom([ready], log)),
        builder: { vaultOnChain: readOnTheDevice },
        me,
        myRecordsKey: 'ff'.repeat(32),
        records,
        signers: async () => [{ id: ADA.seat, wrappingPublicKey: wrapping.publicKey }]
      };
      await openCompanyVaultPool(doors, VAULT, nothingToCheck, async () => [readerOf(ADA)]);
      const theVaults = await anUnsetNewerSecret(records);
      await depositIntoCompanyVault(
        {
          ...doors,
          company: LABEL,
          account: ACCOUNT,
          inFlight: inFlightInMemory(),
          ...NO_COINS_COMPARED,
          builder: { ...builder(log), secretIsTheVaults: async (i) => i.secret === theVaults },
          pay: async () => {
            log.push('paid');
            return 'X';
          },
          handOver: theWalletOver({ deposit: async () => undefined })
        },
        VAULT,
        { token: 'ab'.repeat(32), value: 7n }
      ).catch(() => undefined);
      /* RED WHEN: a deposit refuses, or chooses its coin, under the records' newest secret when the vault holds an earlier one. */
      expect(log.some((l) => l.startsWith('build deposit'))).toBe(true);
      const newestRecord = (await records('nonce-secret').get(VAULT))!;
      expect([newestRecord.version, newestSecretIn(newestRecord)]).toEqual([3, theVaults]);
    });
  });

  describe("EACH PROPOSAL OF A NEW VAULT'S START IS APPROVED AND CARRIED OUT BY ANOTHER SIGNER, WITH THE START'S OWN CHECKS", () => {
    const VIEWING = '44'.repeat(32) as Hex;
    /* Bo raised both rounds on his own device; this device is Ada's, approving them. */
    const BOS = '55'.repeat(32) as Hex;
    const ADOPTION = {
      proposal: 'a1'.repeat(32),
      payload: 'a2'.repeat(32),
      named: 'a3'.repeat(32),
      salt: 'a4'.repeat(32)
    };
    const RUN = { proposal: 'b7'.repeat(32), payload: 'b8'.repeat(32), named: 'b9'.repeat(32), salt: 'ba'.repeat(32) };
    const filed = (id: string, chainId: string, digest: string, sealedBody: Sealed): SealedProposal => {
      const f = signProposalFiling(
        'acc_1',
        {
          id,
          digest: digest as Hex,
          chainId: chainId as Hex,
          keyEpoch: 0,
          createdAt: '2026-11-01T00:00:00.000Z',
          sealed: sealedBody
        },
        BOS
      );
      return {
        id,
        accountId: 'acc_1',
        status: 'open',
        createdAt: f.createdAt,
        digest: f.digest,
        chainId: f.chainId,
        approvalCount: 1,
        keyEpoch: 0,
        sealed: f.sealed,
        filedBy: f.filedBy,
        raisedAt: f.createdAt
      };
    };
    const adoptionRecord = (vault = VAULT, again?: string) =>
      filed(
        'prp_adoptionOfAb',
        ADOPTION.proposal,
        ADOPTION.payload,
        sealGovernanceProposal({
          accountId: 'acc_1',
          viewingKey: VIEWING,
          kind: 'adopt-vault',
          summary: 'Add a new vault to the company',
          noVault: ADOPTION.named as Hex,
          body: { vault, ...(again === undefined ? {} : { again }) },
          change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: ADOPTION.salt as Hex },
          proposedBy: 'bo'
        })
      );
    const secretRecord = (window = { opensAt: '1', closesAt: '2' }, chainId = RUN.proposal, id = 'prp_firstSecretB') =>
      filed(
        id,
        chainId,
        RUN.payload,
        sealVaultSecretProposal({
          accountId: 'acc_1',
          viewingKey: VIEWING,
          summary: 'Finish setting up a new vault',
          run: { vault: VAULT as Hex, root: 'b5'.repeat(32) as Hex, payees: '1', ...window },
          change: { asset: 'b6'.repeat(32), amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: RUN.salt as Hex },
          proposedBy: 'bo'
        })
      );
    /*
     * The chain both rounds stand on, as this device reads it: each open, counted at the raiser's one approval, at a bar
     * of `needed`; an approval sent adds one, an adoption or a secret sent carries it out, a copy sent writes it.
     */
    const start = async (
      over: {
        needed?: number;
        mine?: boolean;
        stale?: boolean;
        closeShownAfterReads?: number;
        adopted?: boolean;
        set?: boolean;
        inWindow?: boolean;
        records?: SealedProposal[];
        approvers?: Parameters<typeof createCompanyVault>[0]['approvers'];
        refuse?: string;
        copyFails?: number;
        beforeARemoval?: boolean;
        earlier?: { secret: string } | { unheld: true } | null;
        held?: string;
        noRun?: boolean;
        retired?: boolean;
        everStarted?: boolean;
        /* Why the vault is not one the company held from its first transaction, or not one it holds now, asked `again`. */
        notHeld?: (again: boolean) => string | null;
      } = {}
    ) => {
      const log: string[] = [];
      const chain = {
        approvals: 1,
        mine: over.mine ?? false,
        adopted: over.adopted ?? false,
        set: over.set ?? false,
        copied: false,
        adoptionOpen: !(over.adopted ?? false),
        stale: over.stale === true,
        closeShowsIn: 0
      };
      const kept = proposalsKeptInATest({
        signingSecret: '11'.repeat(32) as Hex,
        kept: over.records ?? [adoptionRecord(), secretRecord()]
      });
      const a = ada([walletRead(committeeKey)], log);
      await a.records('nonce-secret').put(VAULT, startNonceSecret(VAULT, [readerOf(ADA)]));
      const carried: { id: string; body: unknown }[] = [];
      const proposals = {
        ...kept.doors,
        carried: async (id: string, body: Parameters<NonNullable<typeof kept.doors.carried>>[1]) => {
          carried.push({ id, body });
          if (id === over.refuse)
            throw new Error("the service's read of the chain still shows this first secret run open");
          return kept.doors.carried!(id, body);
        }
      };
      let copyFails = over.copyFails ?? 0;
      const asked: { previous?: string; earlier?: readonly string[] }[] = [];
      const setWith: (string | undefined)[] = [];
      const raised: { proposal: string; opensAt: string; closesAt: string }[] = [];
      const t0 = { raised };
      const b: VaultBuilderClient = {
        ...builder(log),
        governedCall: async (i) => {
          log.push(`built ${i.order.circuit}`);
          const w = i.order as { run?: { opensAt: unknown; closesAt: unknown }; proposal?: unknown };
          if (i.order.circuit === 'propose' && w.run !== undefined)
            raised.push({
              proposal: String(w.proposal),
              opensAt: String(w.run.opensAt),
              closesAt: String(w.run.closesAt)
            });
          return { tx: `T-${i.order.circuit}` };
        },
        closeExpired: async () => {
          log.push('built closeDeadProposal');
          return { tx: 'T-close' };
        },
        setNonceSecret: async (i) => {
          log.push('built set');
          setWith.push(i.earlier);
          return { tx: 'S' };
        },
        writeSecretCopy: async () => {
          log.push('built copy');
          return { tx: 'C' };
        },
        roundsOnChain: async (i) => Object.fromEntries(i.chainIds.map((id) => [id, { held: 'never', approvals: 0 }])),
        vaultAsDeployed: async (i) => {
          log.push(`read who held it ${i.again === true ? 'now' : 'from the start'}`);
          return { refusal: over.notHeld?.(i.again === true) ?? null };
        },
        startStanding: async (i) => {
          if (chain.closeShowsIn > 0 && --chain.closeShowsIn === 0) chain.adoptionOpen = false;
          const mine = (i.readers ?? [])[0] ?? '';
          if (i.secret !== undefined)
            asked.push({
              ...(i.previous === undefined ? {} : { previous: i.previous }),
              ...(i.earlier === undefined ? {} : { earlier: i.earlier })
            });
          return {
            standing: {
              adopted: chain.adopted,
              retired: over.retired ?? false,
              everStarted: over.everStarted ?? chain.copied,
              removals: 0,
              adoption: {
                ...ADOPTION,
                open: chain.adoptionOpen,
                approvals: chain.approvals,
                needed: over.needed ?? 2,
                stale: chain.adoptionOpen && chain.stale,
                approvedHere: chain.mine
              },
              ...(i.secret === undefined
                ? {}
                : {
                    secret: {
                      set: chain.set,
                      another: false,
                      rootIsThisRuns: true,
                      written: [chain.copied],
                      started: chain.copied,
                      held: over.held ?? '00'.repeat(32),
                      landed: [RUN.proposal, ...raised.map((r) => r.proposal)],
                      ...(over.earlier === undefined ? {} : { earlier: over.earlier }),
                      run:
                        chain.set || (over.noRun === true && t0.raised.length === 0)
                          ? null
                          : {
                              ...RUN,
                              open: true,
                              approvals: chain.approvals,
                              needed: over.needed ?? 2,
                              stale: false,
                              approvedHere: chain.mine,
                              opensAt: '1',
                              closesAt: '2',
                              inWindow: over.inWindow ?? true,
                              beforeARemoval: over.beforeARemoval ?? false
                            },
                      ...(i.window === undefined
                        ? {}
                        : {
                            raise: {
                              ...RUN,
                              proposal:
                                i.window.opensAt === '1' && i.window.closesAt === '2' ? RUN.proposal : 'ee'.repeat(32),
                              opensAt: i.window.opensAt,
                              closesAt: i.window.closesAt
                            }
                          })
                    }
                  })
            },
            ...(i.secret === undefined
              ? {}
              : {
                  run: secretRunStandIn({
                    root: 'b5'.repeat(32),
                    payees: '1',
                    asset: 'b6'.repeat(32),
                    salt: RUN.salt,
                    nonce: 'bb'.repeat(32),
                    copiesRoot: 'bc'.repeat(32),
                    count: '1',
                    previous: i.previous ?? '00'.repeat(32),
                    copies: [{ reader: mine, parts: sealed(i.secret, mine), path: [] }]
                  })
                })
          };
        }
      };
      const service = serviceFrom([heldByThem], log, {
        startAccountCall: async (_v, body) => {
          log.push(`sent ${body.call}`);
          if (body.call === 'approve') {
            chain.approvals += 1;
            chain.mine = true;
          }
          if (body.call === 'closeDeadProposal') {
            chain.closeShowsIn = over.closeShownAfterReads ?? 0;
            chain.adoptionOpen = chain.closeShowsIn > 0;
          }
          if (body.call === 'adopt') {
            chain.adopted = true;
            chain.adoptionOpen = false;
          }
          return { txRef: 't' };
        },
        startSecret: async () => {
          log.push('sent secret');
          chain.set = true;
          return { txRef: 't' };
        },
        startCopy: async () => {
          if (copyFails > 0) {
            copyFails -= 1;
            throw Object.assign(new Error('the page was closed'), { nothingWasSent: true });
          }
          log.push('sent copy');
          chain.copied = true;
          return { txRef: 't' };
        }
      });
      const doors = {
        ...pacing,
        ...walletReadsTheVault,
        ...a,
        account: ACCOUNT,
        service,
        handOver: theWalletOver(service, async () => undefined),
        builder: b,
        proposals,
        ...(over.approvers === undefined ? {} : { approvers: over.approvers })
      };
      const filedBefore = (await a.records('nonce-secret').versions(VAULT)).length;
      /* What this device filed in the vault's records since the start of the test: approving and carrying out file nothing. */
      const filedSince = async () => [
        (await a.records('nonce-secret').versions(VAULT)).length - filedBefore,
        await a.records('pool').get(VAULT)
      ];
      return {
        doors,
        log,
        chain,
        kept,
        carried,
        filedSince,
        asked,
        setWith,
        raised,
        a,
        sent: () => log.filter((l) => l.startsWith('sent '))
      };
    };
    const ADOPT = { vault: VAULT as Hex, round: 'adoption' as const, proposal: 'prp_adoptionOfAb' };
    const SECRET = { vault: VAULT as Hex, round: 'first-secret' as const, proposal: 'prp_firstSecretB' };

    it('another signer approves the adoption, and carries it out once the chain counts its bar, writing it down and filing nothing', async () => {
      const t = await start();
      /* RED WHEN: a second signer cannot approve a vault's adoption outside the vault's own setup. */
      expect(await approveStartRoundHere(t.doors, ADOPT)).toBe('approved');
      expect(t.sent()).toEqual(['sent approve']);
      /* RED WHEN: the adoption is carried out with no step of its own reading the chain's count first. */
      expect(await carryStartRoundHere(t.doors, ADOPT)).toEqual({ state: 'carried-out', said: null });
      expect(t.sent()).toEqual(['sent approve', 'sent adopt']);
      /* RED WHEN: the adoption the chain carried out stays open in the company's records. */
      expect(t.kept.kept.find((r) => r.id === ADOPT.proposal)?.status).toBe('executed');
      /* RED WHEN: approving or carrying out a round of the start files a version of the vault's secret or pool. */
      expect(await t.filedSince()).toEqual([0, null]);
    });

    describe("A VAULT NOT YET IN USE IS HELD BY THE COMPANY'S SUPER ADMINS FROM ITS FIRST TRANSACTION, OR NO SIGNER ACTS ON IT", () => {
      const OTHER_KEYS = 'this is not a vault this company can use: it is held by other keys.';
      const ACTS = [startRoundOpenedHere, approveStartRoundHere, carryStartRoundHere];

      it('one first held by other keys is refused when its adoption is opened, approved and carried out, the service answering yes to all of it', async () => {
        for (const act of ACTS) {
          const t = await start({ needed: 1, notHeld: () => OTHER_KEYS });
          const e: unknown = await act(t.doors, ADOPT).catch((x: unknown) => x);
          /* RED WHEN: a signer's wallet opens, approves or carries out the adoption of a vault held by one person's own keys. */
          expect(e).toBeInstanceOf(StartRoundRefused);
          expect(e).toMatchObject({
            nothingWasSent: true,
            message: expect.stringMatching(/held by other keys\. Nothing was sent\. Do not approve it/u)
          });
          expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
        }
      });

      it('one that cannot be read is neither opened, approved nor carried out', async () => {
        for (const act of ACTS) {
          const t = await start({
            needed: 1,
            notHeld: () => {
              throw new Error('the indexer did not answer');
            }
          });
          /* RED WHEN: a vault whose first transaction could not be read is approved as if it had been read. */
          await expect(act(t.doors, ADOPT)).rejects.toThrow(/the indexer did not answer/u);
          expect(t.sent()).toEqual([]);
        }
      });

      it('one no read answered for in time is refused as nothing sent, never as something this signer sent', async () => {
        for (const act of ACTS) {
          const t = await start({
            needed: 1,
            notHeld: () => {
              throw new ReadRanOutOfTime('no answer');
            }
          });
          const e: unknown = await act(t.doors, ADOPT).catch((x: unknown) => x);
          /* RED WHEN: a signer who opens or approves another's vault is told that a send of theirs may be on its way. */
          expect(e).toMatchObject({
            nothingWasSent: true,
            message: expect.stringMatching(/could not read the chain in time/u)
          });
          expect(String(e)).not.toMatch(/it was sent/u);
          expect(t.sent()).toEqual([]);
        }
      });

      it('a first secret approved before the super admins changed starts no vault after it: refused when opened, approved and carried out', async () => {
        for (const act of ACTS) {
          const t = await start({ adopted: true, needed: 1, notHeld: () => OTHER_KEYS });
          /* RED WHEN: approvals given before a change of super admins set a vault's first secret after it. */
          await expect(act(t.doors, SECRET)).rejects.toThrow(/held by other keys\. Nothing was sent\./u);
          expect(t.sent()).toEqual([]);
        }
      });

      it('a first secret is acted on only once the chain shows the vault adopted', async () => {
        for (const act of ACTS) {
          const t = await start({ needed: 1 });
          /* RED WHEN: a first secret is approved for a vault the company's account has not adopted, to be set whenever it is. */
          await expect(act(t.doors, SECRET)).rejects.toThrow(/has adopted.* Approve its adoption first\./u);
          expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
        }
      });

      it('a vault already in use is not asked who held it: its adoption is written down and its secret still changes after the super admins did', async () => {
        const adopted = await start({ adopted: true, notHeld: () => OTHER_KEYS });
        /* RED WHEN: work the chain already shows done is refused, so it is never written down. */
        expect(await carryStartRoundHere(adopted.doors, ADOPT)).toEqual({ state: 'carried-out', said: null });
        const inUse = await start({ adopted: true, everStarted: true, notHeld: () => OTHER_KEYS });
        /* RED WHEN: a change of super admins stops a later secret of a vault the company already uses. */
        expect(await approveStartRoundHere(inUse.doors, SECRET)).toBe('approved');
        for (const t of [adopted, inUse]) expect(t.log.filter((l) => l.startsWith('read who held it'))).toEqual([]);
      });

      it('one named as adopted again is held to who holds it now only when the chain shows the company retired it', async () => {
        const heldNowAlone = (again: boolean) => (again ? null : OTHER_KEYS);
        const again = [adoptionRecord(VAULT, 'c7'.repeat(32)), secretRecord()];
        const retired = await start({ records: again, retired: true, notHeld: heldNowAlone });
        /* RED WHEN: a vault the company retired is never adopted again once its super admins changed. */
        expect(await approveStartRoundHere(retired.doors, ADOPT)).toBe('approved');
        const never = await start({ records: again, retired: false, notHeld: heldNowAlone });
        /* RED WHEN: a record's own word that the company once retired the vault lets one it never held be adopted. */
        await expect(approveStartRoundHere(never.doors, ADOPT)).rejects.toThrow(/held by other keys/u);
        expect(never.log).toContain('read who held it from the start');
        expect(never.sent()).toEqual([]);
      });
    });

    it('an approval the chain already counts builds nothing, and a round short of its bar is not carried out', async () => {
      const t = await start({ mine: true, needed: 3 });
      /* RED WHEN: this seat's approval is built again when the chain already counts it, which the chain refuses. */
      expect(await approveStartRoundHere(t.doors, ADOPT)).toBe('counted');
      /* RED WHEN: an adoption short of its bar is sent to be carried out. */
      expect(await carryStartRoundHere(t.doors, ADOPT)).toEqual({ state: 'waiting', said: null });
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it('an adoption raised before a signer was removed is closed on the chain, then refused in words that say it was closed', async () => {
      for (const act of [approveStartRoundHere, carryStartRoundHere]) {
        const t = await start({ stale: true, closeShownAfterReads: 2 });
        const e = await act(t.doors, ADOPT).then(
          () => null,
          (x: unknown) => {
            assert(x instanceof StartRoundRefused);
            return x;
          }
        );
        /* RED WHEN: a stale adoption is approved or carried out, or refused without the kind a page says it by. */
        expect(e).toBeInstanceOf(StartRoundRefused);
        expect(e!.stoppedAt).toBe(START_STOP.adoptionStale);
        /* RED WHEN: the words send the person to withdraw it, say the vault is empty, or do not say it was closed. */
        expect(e!.message).not.toMatch(/withdraw|holds nothing|new vault/u);
        expect(e!.message).toMatch(/This device closed it on the chain\. Whoever sets the vault up raises it again/u);
        /* RED WHEN: a signer who only approves or carries leaves the voided adoption open until the setter's device returns. */
        expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([
          'built closeDeadProposal',
          'sent closeDeadProposal'
        ]);
        /* RED WHEN: the stop comes before the chain shows the adoption closed, so a page offers to raise it over an open one. */
        expect(t.chain.adoptionOpen).toBe(false);
      }
    });

    describe("A RUN REPLACING THE VAULT'S SECRET, RAISED FROM THIS DEVICE", () => {
      const NEXT = `${'5f'.repeat(31)}00`;
      const HELD = 'c4'.repeat(32);

      it("is raised over the commitment the vault holds, for a day, its record carrying each reader's own copy, its tree kept in the wallet first", async () => {
        const t = await start({ held: HELD, set: false, noRun: true, records: [adoptionRecord()] });
        const order: string[] = [];
        const doors = {
          ...t.doors,
          secretKeptHere: {
            keep: async () => undefined,
            held: async () => ({ records: [], unread: 0 }),
            drop: async () => undefined,
            keepRun: async () => {
              order.push('kept');
            }
          }
        };
        t.log.length = 0;
        const out = await raiseASecretRunHere(doors, VAULT as Hex, NEXT as Hex).then(
          () => 'raised',
          (e: Error) => e.message
        );
        expect(out).toBe('raised');
        /* RED WHEN: a replacement is made over zero, as a first secret is: the vault refuses it. */
        expect(t.asked.some((a) => a.previous === HELD)).toBe(true);
        /* RED WHEN: a replacement is given the first secret's fourteen days, so a run nobody carries holds every later one up. */
        expect(t.raised.map((r) => BigInt(r.closesAt) - BigInt(r.opensAt))).toEqual([86_400n + 600n]);
        const rec = t.kept.kept.find((r) => r.chainId === t.raised[0]!.proposal)!;
        const opened = startRecordOpened(VIEWING, rec)!;
        /* RED WHEN: the record leaves out the commitment it replaces or a reader's copy, so no other signer can approve or carry it. */
        expect(opened.previous).toBe(HELD);
        expect(opened.copies?.map((c) => c.reader)).toEqual([t.a.mine]);
        /* RED WHEN: the raise goes out before the copies tree is kept in this wallet. */
        expect(order).toEqual(['kept']);
        expect(t.log).toContain('built propose');
        /* RED WHEN: the service is not told the chain holds the raise, so it never writes the change down as carried out. */
        expect(t.kept.log).toContain(`told ${rec.id}`);
      });

      it("A FUNDED RETIRED VAULT'S SECRET IS REPLACED THROUGH THE SAME READ, RAISE AND APPROVAL, READ AS HELD FOR THE CHANGE ALONE", async () => {
        const t = await start({ held: HELD, set: false, noRun: true, records: [adoptionRecord()] });
        /* The account retired the vault: the wallet's read of who holds the company lists it among no adopted vaults. */
        const retiredRead = async (_vault: string) => ({
          holders: { ...(await walletReadsTheVault.onChain(VAULT)).holders, adoptedVaults: [] }
        });
        const kept = {
          keep: async () => undefined,
          held: async () => ({ records: [], unread: 0 }),
          drop: async () => undefined,
          keepRun: async () => undefined
        };
        const asRetired = { ...t.doors, onChain: retiredRead, secretKeptHere: kept };
        t.log.length = 0;
        /* The read the change of a secret starts from refuses a vault the account does not hold, before anything is built or sent. */
        await expect(theVaultReadForItsStart(asRetired, VAULT as Hex)).rejects.toThrow(
          /not one your company's account has adopted/u
        );
        /*
         * RED WHEN: a retired vault's secret cannot be changed from the device, so its private money stays on a secret a
         * signer who left can open: read as held for the change, the read, the raise and the approval go through.
         */
        const doors = heldForItsSecret(asRetired, [VAULT as Hex]);
        expect((await theVaultReadForItsStart(doors, VAULT as Hex)).refusal).toBeNull();
        expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
        const raised = await raiseASecretRunHere(doors, VAULT as Hex, NEXT as Hex);
        expect(t.log).toContain('built propose');
        expect(raised.at.standing.secret?.run?.approvals).toBe(1);
        const at = await secretRunApprovedHere(
          doors,
          VAULT as Hex,
          raised.at,
          raised.run,
          raised.at.standing.secret!.run!,
          "Change the vault's secret"
        );
        /* The approval is this seat's, counted on the chain: the run then stands at the bar it needs. */
        expect(t.sent()).toContain('sent approve');
        expect(at.standing.secret?.run?.approvedHere).toBe(true);
        /* RED WHEN: a vault the account never retired is admitted too. */
        await expect(theVaultAsItsSignersHoldIt(doors, 'dd'.repeat(32) as Hex)).rejects.toThrow(
          /not one your company's account has adopted/u
        );
        /* RED WHEN: the gate is got past by rewriting the wallet's read, so every reader of it takes the retired vault as adopted. */
        expect((await doors.onChain(VAULT as Hex)).holders.adoptedVaults).not.toContain(VAULT);
      });

      it('is refused for a vault that holds no secret yet, and for one that already holds this secret, sending nothing', async () => {
        const none = await start({ records: [adoptionRecord()] });
        /* RED WHEN: a vault's first secret is set through a replacement, past its start's own checks. */
        await expect(raiseASecretRunHere(none.doors, VAULT as Hex, NEXT as Hex)).rejects.toThrow(
          /holds no secret yet/u
        );
        const set = await start({ held: HELD, set: true, records: [adoptionRecord()] });
        await expect(raiseASecretRunHere(set.doors, VAULT as Hex, NEXT as Hex)).rejects.toThrow(
          /already holds this secret/u
        );
        expect([...none.log, ...set.log].filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
      });
    });

    describe("NO FRESH SECRET IS RAISED BESIDE ANOTHER SIGNER'S RUN THAT MAY STILL SET ONE", () => {
      const MINE = ADA.seat;
      const OTHER = `${'3e'.repeat(31)}00`;
      const NOW_MS = Date.parse('2026-11-01T12:00:00.000Z');
      /* Bo's record of his own replacement run, sealing a copy of his secret to this signer's key. */
      const bos = (createdAt: string) => {
        const f = signProposalFiling(
          'acc_1',
          {
            id: 'prp_bosRunAAAAAA',
            digest: RUN.payload as Hex,
            chainId: RUN.proposal as Hex,
            keyEpoch: 0,
            createdAt,
            sealed: sealVaultSecretProposal({
              accountId: 'acc_1',
              viewingKey: VIEWING,
              summary: "Replace the vault's secret",
              run: {
                vault: VAULT as Hex,
                root: 'b5'.repeat(32) as Hex,
                payees: '1',
                opensAt: '1',
                closesAt: '2',
                previous: 'c4'.repeat(32) as Hex,
                copies: [{ reader: MINE as Hex, parts: sealed(OTHER, MINE) as Hex[] }]
              },
              change: {
                asset: 'b6'.repeat(32),
                amount: 0n,
                batchDigest: '00'.repeat(32) as Hex,
                salt: RUN.salt as Hex
              },
              proposedBy: 'bo'
            })
          },
          BOS
        );
        return { ...f, accountId: 'acc_1', status: 'open' as const, approvalCount: 1, createdAt };
      };
      const refusalOf = async (
        rec: SealedProposal,
        chain: { landed: boolean; inWindow?: boolean; beforeARemoval?: boolean; unread?: boolean },
        mine: string | null = `${'5f'.repeat(31)}00`
      ) => {
        const log: string[] = [];
        const a = ada([null], log);
        const base = chainBuilder(log, {})();
        const standingHere: VaultBuilderClient = {
          ...base,
          startStanding: async (i) => {
            if (chain.unread === true) throw new Error('the worker stopped');
            const { standing } = await base.startStanding(i);
            const secret = {
              set: false,
              another: false,
              held: 'c4'.repeat(32),
              landed: chain.landed ? [RUN.proposal] : [],
              rootIsThisRuns: false,
              written: [],
              started: false,
              ...(i.window === undefined ? {} : { raise: { ...RUN, ...i.window } }),
              run: chain.landed
                ? {
                    ...RUN,
                    open: true,
                    approvals: 1,
                    needed: 2,
                    stale: false,
                    approvedHere: false,
                    opensAt: '1',
                    closesAt: '2',
                    inWindow: chain.inWindow ?? true,
                    beforeARemoval: chain.beforeARemoval ?? false
                  }
                : null
            };
            return { standing: { ...standing, secret } };
          }
        };
        const doors: CreateVaultDoors = {
          ...pacing,
          ...walletReadsTheVault,
          ...a,
          account: ACCOUNT,
          service: serviceFrom([heldByThem], log),
          builder: standingHere,
          clock: () => NOW_MS,
          proposals: {
            ...a.proposals,
            accountId: 'acc_1',
            companyKeys: VIEWING,
            service: { ...a.proposals.service, sealedProposals: async () => [rec] }
          }
        };
        const blank = { blockHash: '', zswapState: '', parameters: '', accountState: '', vaultState: '' };
        const read = await base.startStanding({
          vault: VAULT,
          account: ACCOUNT,
          accountState: '',
          vaultState: '',
          now: '0'
        });
        const at: StartStanding = {
          chain: { ...blank, account: ACCOUNT },
          now: 0n,
          standing: read.standing,
          run: read.run
        };
        const own = mine === null ? null : { secret: mine as Hex, readers: [MINE as Hex] };
        return noOtherRunStanding(doors, VAULT as Hex, at, own).then(
          () => null,
          (e: Error) => (e instanceof AnotherSecretOpen ? e.message : `not told as another run: ${e.message}`)
        );
      };

      it('refuses beside a run the chain holds open in its window, and beside one whose raise may still land, naming it; passes over one that can no longer', async () => {
        const recent = new Date(NOW_MS - 3_600_000).toISOString();
        const old = new Date(NOW_MS - 2 * 86_400_000).toISOString();
        /* RED WHEN: a fresh secret is raised while another signer's run, opened from this signer's own copy, may still set one. */
        expect(await refusalOf(bos(old), { landed: true })).toMatch(
          /prp_bosRunAAAAAA, another run setting a new secret for this vault, open on the chain/u
        );
        expect(await refusalOf(bos(recent), { landed: false })).toMatch(/whose raise may still reach the chain/u);
        /* RED WHEN: before a secret is made, an open run is not found, so a second secret is made beside it. */
        expect(await refusalOf(bos(old), { landed: true }, null)).toMatch(
          /^Setting up this vault .*open on the chain/u
        );
        /* RED WHEN: a run that can no longer set a secret holds every later one up. */
        expect(await refusalOf(bos(old), { landed: false })).toBeNull();
        expect(await refusalOf(bos(old), { landed: true, inWindow: false })).toBeNull();
        expect(await refusalOf(bos(old), { landed: true, beforeARemoval: true })).toBeNull();
        /* The run for this very secret is not another one. */
        expect(await refusalOf(bos(recent), { landed: false }, OTHER)).toBeNull();
      });

      it("refuses, naming that the proposals could not be checked, when another run's standing cannot be read", async () => {
        /* RED WHEN: a read of another signer's run that fails is taken as that run holding nothing up. */
        expect(
          await refusalOf(bos(new Date(NOW_MS - 3_600_000).toISOString()), { landed: true, unread: true })
        ).toMatch(
          /^not told as another run: .*the company's proposals could not be checked against the chain, so no secret run was raised \(the worker stopped\)/u
        );
      });
    });

    it('a secret run raised before a signer was removed is neither approved nor carried out, and its words say raising it again clears it', async () => {
      const t = await start({ adopted: true, beforeARemoval: true });
      for (const act of [approveStartRoundHere, carryStartRoundHere]) {
        const e = await act(t.doors, SECRET).then(
          () => null,
          (x: unknown) => {
            assert(x instanceof StartRoundRefused);
            return x;
          }
        );
        /* RED WHEN: a run that seals the secret to a seat removed since its raise is approved or carried by this device. */
        expect(e).toBeInstanceOf(StartRoundRefused);
        expect(e!.message).toMatch(/a signer was removed after this secret run was raised/u);
        expect(e!.message).toMatch(/Raising the run again seals it to the signers there are now/u);
      }
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    describe("A RUN REPLACING THE VAULT'S SECRET, OPENED FROM THIS SIGNER'S OWN COPY IN BO'S RECORD", () => {
      const PREVIOUS = 'c4'.repeat(32);
      const NEXT = `${'5d'.repeat(31)}00`;
      /* Bo's record of a run replacing the vault's secret: the commitment it replaces and every reader's own sealed copy. */
      const replacing = (mine: string) =>
        filed(
          'prp_firstSecretB',
          RUN.proposal,
          RUN.payload,
          sealVaultSecretProposal({
            accountId: 'acc_1',
            viewingKey: VIEWING,
            summary: "Replace the vault's secret",
            run: {
              vault: VAULT as Hex,
              root: 'b5'.repeat(32) as Hex,
              payees: '1',
              opensAt: '1',
              closesAt: '2',
              previous: PREVIOUS as Hex,
              copies: [{ reader: mine as Hex, parts: sealed(NEXT, mine) as Hex[] }]
            },
            change: { asset: 'b6'.repeat(32), amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: RUN.salt as Hex },
            proposedBy: 'bo'
          })
        );
      /* This device's seat: Ada's, whose own copy her wallet opens. */
      const replacement = async (over: Parameters<typeof start>[0] = {}) =>
        start({
          adopted: true,
          everStarted: true,
          ...over,
          records: [adoptionRecord(), replacing(ADA.seat)]
        });

      it("is made from the secret this signer's own copy opens to, over the commitment the record names, and kept in the wallet before it is approved", async () => {
        const t = await replacement();
        const keptRuns: unknown[] = [];
        const doors = {
          ...t.doors,
          secretKeptHere: {
            keep: async () => undefined,
            held: async () => ({ records: [], unread: 0 }),
            drop: async () => undefined,
            keepRun: async (_v: Hex, r: unknown) => {
              keptRuns.push(r);
            }
          }
        };
        /* RED WHEN: the approver reads the secret back from the company's records, which hold only the one it replaces. */
        expect(await approveStartRoundHere(doors, SECRET)).toBe('approved');
        expect(t.asked.at(-1)?.previous).toBe(PREVIOUS);
        /* RED WHEN: the approval goes out before the run's copies tree is kept in this wallet. */
        expect(keptRuns.length).toBe(1);
        /* RED WHEN: the kept tree leaves out the commitment the run replaces, so its copies cannot be written from it. */
        expect(keptRuns[0]).toHaveProperty('previous', PREVIOUS);
        expect(t.sent()).toEqual(['sent approve']);
      });

      it('carried out, the secret is set carrying the one the vault last had every copy written for', async () => {
        const t = await replacement({ needed: 1, earlier: { secret: 'e1'.repeat(31) + '00' } });
        expect((await carryStartRoundHere(t.doors, SECRET)).state).toBe('carried-out');
        /* RED WHEN: a replacement is built with zero as its earlier secret, which the vault refuses once a secret took money. */
        expect(t.setWith).toEqual(['e1'.repeat(31) + '00']);
      });

      it('carried out by a device that holds no secret the vault last had every copy written for, nothing is sent, and it says who can carry it', async () => {
        const t = await replacement({ needed: 1, earlier: { unheld: true } });
        await expect(carryStartRoundHere(t.doors, SECRET)).rejects.toThrow(
          /A signer whose company records or own copy on the chain hold that secret carries the run instead/u
        );
        expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
      });
    });

    it('an adoption that would leave a vault short of signers who may approve its runs is neither approved nor carried out', async () => {
      const approvers = async () =>
        approverRosterFrom({
          threshold: 2,
          vaultThresholds: [],
          seated: [{ leaf: 'e1', rights: EVERY_RIGHT }],
          adoptedVaults: [],
          companyWide: 'cc'.repeat(32)
        });
      const t = await start({ approvers, needed: 1 });
      for (const act of [approveStartRoundHere, carryStartRoundHere]) {
        /* RED WHEN: the vault check is skipped when another signer approves or carries out the adoption. */
        expect(
          (
            await act(t.doors, ADOPT).then(
              () => null,
              (x: unknown) => {
                assert(x instanceof StartRoundRefused);
                return x;
              }
            )
          )?.stoppedAt
        ).toBe(START_STOP.tooFewApprovers);
      }
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it("a record under the proposal's name that is not this vault's, as this device makes it, is refused before anything is built", async () => {
      const t = await start({
        records: [adoptionRecord('cd'.repeat(32)), secretRecord({ opensAt: '1', closesAt: '3' })]
      });
      /* RED WHEN: the record is taken for the vault's adoption on its name alone, whatever vault it opens to. */
      await expect(approveStartRoundHere(t.doors, ADOPT)).rejects.toThrow(/no adoption of this vault under that name/u);
      /* RED WHEN: a run whose identity over its window is not the one made from the filed secret is approved. */
      await expect(approveStartRoundHere(t.doors, SECRET)).rejects.toThrow(/not the secret run of this vault/u);
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it('a set-up record withdrawn for a raise that could no longer land is never approved or carried out as a proposal still standing', async () => {
      const t = await start({
        records: [
          { ...adoptionRecord(), status: 'cancelled' },
          { ...secretRecord(), status: 'cancelled' }
        ]
      });
      for (const named of [ADOPT, SECRET]) {
        for (const act of [approveStartRoundHere, carryStartRoundHere, startRoundOpenedHere]) {
          /* RED WHEN: a withdrawn record is opened, approved or carried out, counted beside the record that replaced it. */
          await expect(act(t.doors, named), named.round).rejects.toThrow(/withdrawn/u);
        }
      }
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it('another signer approves the first secret run, with every check the start makes, and carries it out: set, copied and written down', async () => {
      const t = await start({ adopted: true });
      const shown: unknown[] = [];
      const reads = t.doors.secretReaders.read;
      t.doors.secretReaders = {
        ...t.doors.secretReaders,
        read: async (v, firstSecret) => {
          shown.push(firstSecret);
          return reads(v, firstSecret);
        }
      };
      expect(await approveStartRoundHere(t.doors, SECRET)).toBe('approved');
      /* RED WHEN: the run is approved without the wallet shown the vault and every reader its secret is sealed to. */
      expect(shown).toEqual([undefined, { readers: [{ key: t.doors.mine, name: 'Ada' }] }]);
      expect(t.sent()).toEqual(['sent approve']);
      expect(await carryStartRoundHere(t.doors, SECRET)).toEqual({ state: 'carried-out', said: null });
      /* RED WHEN: carrying the run out sets the secret and leaves the signers' sealed copies unwritten, or sends anything else. */
      expect(t.sent()).toEqual(['sent approve', 'sent secret', 'sent copy']);
      /* RED WHEN: the first secret run, carried out on the chain, stays open in the company's records. */
      expect(t.carried).toEqual([
        {
          id: SECRET.proposal,
          body: expect.objectContaining({
            vault: VAULT,
            run: {
              root: 'b5'.repeat(32),
              opensAt: '1',
              closesAt: '2',
              salt: RUN.salt,
              nonce: 'bb'.repeat(32),
              copiesRoot: 'bc'.repeat(32),
              count: '1'
            }
          })
        }
      ]);
      expect(t.kept.kept.find((r) => r.id === SECRET.proposal)?.status).toBe('executed');
      expect(await t.filedSince()).toEqual([0, null]);
    });

    it('a first secret run is written down only once the chain shows the vault started: on opening it after, and never before', async () => {
      const t = await start({ adopted: true, needed: 3 });
      /* RED WHEN: a run the chain has not carried out is written down as carried out. */
      expect(await startRoundOpenedHere(t.doors, SECRET)).toEqual({ chainId: RUN.proposal, said: null });
      expect(await carryStartRoundHere(t.doors, SECRET)).toEqual({ state: 'waiting', said: null });
      expect(t.carried).toEqual([]);
      t.chain.set = true;
      /* RED WHEN: a run whose secret is set and whose sealed copies are still owed is written down as done, while the vault takes nothing. */
      expect(await startRoundOpenedHere(t.doors, SECRET)).toEqual({ chainId: RUN.proposal, said: null });
      expect(t.carried).toEqual([]);
      t.chain.copied = true;
      /* RED WHEN: a run another device carried out stays open in the company's records after this device opens it. */
      expect(await startRoundOpenedHere(t.doors, SECRET)).toEqual({ chainId: RUN.proposal, said: null });
      expect(t.carried.map((c) => c.id)).toEqual([SECRET.proposal]);
      /* RED WHEN: a round the chain shows done is approved again. */
      expect(await approveStartRoundHere(t.doors, SECRET)).toBe('carried-out');
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it('a carrying out cut off between the set and the last sealed copy is finished by the next press, and only then written down', async () => {
      const t = await start({ adopted: true, needed: 1, copyFails: 1 });
      /* The set lands; the copy's send fails, and the press stops. */
      await expect(carryStartRoundHere(t.doors, SECRET)).rejects.toThrow(/the page was closed/u);
      expect(t.chain.set).toBe(true);
      expect(t.carried).toEqual([]);
      /* RED WHEN: a run whose copies are still owed is said carried out on the next press, its copies never written from the approval. */
      expect(await approveStartRoundHere(t.doors, SECRET)).toBe('carried-out');
      expect(await finishedSecretRunHere(t.doors, SECRET)).toEqual({ state: 'carried-out', said: null });
      expect(t.sent()).toEqual(['sent secret', 'sent copy']);
      expect(t.carried.map((c) => c.id)).toEqual([SECRET.proposal]);
      /* RED WHEN: the copies of a set secret are written by the carry step without the reader checks. */
      const u = await start({ adopted: true, set: true });
      u.doors.secretReaders = { ...u.doors.secretReaders, read: async () => null };
      await expect(carryStartRoundHere(u.doors, SECRET)).rejects.toBeInstanceOf(StartRoundRefused);
      expect(u.sent()).toEqual([]);
      /* RED WHEN: a run that closed without its secret set is finished as carried out. */
      expect(await finishedSecretRunHere((await start({ adopted: true })).doors, SECRET)).toBeNull();
    });

    it('a run for the same secret over another window that the service refuses does not stop the run that set it being written down', async () => {
      const twin = secretRecord({ opensAt: '1', closesAt: '3' }, 'ee'.repeat(32), 'prp_secretTwinAA');
      const t = await start({
        adopted: true,
        records: [twin, adoptionRecord(), secretRecord()],
        refuse: 'prp_secretTwinAA',
        set: true
      });
      t.chain.copied = true;
      const opened = await startRoundOpenedHere(t.doors, SECRET);
      /* RED WHEN: the first record the service refuses stops the loop, and the run that set the secret stays open in the records. */
      expect(t.carried.map((c) => c.id)).toEqual(['prp_secretTwinAA', SECRET.proposal]);
      expect(t.kept.kept.find((r) => r.id === SECRET.proposal)?.status).toBe('executed');
      /* RED WHEN: the record that could not be written down is not named. */
      expect(opened.said).toMatch(/^prp_secretTwinAA: /u);
    });

    it('a first secret run whose window has passed is not approved', async () => {
      const t = await start({ adopted: true, inWindow: false });
      /* RED WHEN: a run the account would refuse to carry out is approved. */
      await expect(approveStartRoundHere(t.doors, SECRET)).rejects.toThrow(/has passed/u);
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });
  });
});
