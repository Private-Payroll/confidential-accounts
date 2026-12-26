import { createHash } from 'node:crypto';

import { NO_ASSET } from 'vaults-core/core/assets.js';
import { fromHex, type Hex, parseCanonical, type Sealed, signingPublicKeyOf, unseal } from 'vaults-core/core/crypto.js';
import {
  raiseByOf,
  sealGovernanceProposal,
  sealVaultSecretProposal,
  signProposalFiling
} from 'vaults-core/core/proposal-filing.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { openNonceSecrets, startNonceSecret } from 'vaults-core/midnight/company-nonce-secret.js';
import { runFor } from 'vaults-core/midnight/vault-start.js';
import { readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { assert, describe, expect, it } from 'vitest';

import { proposalsKeptInATest } from './a-vaults-start-proposals.test-support.js';
import { ReadRanOutOfTime } from './read-bound.js';
import { createCompanyVault } from './vault-created-and-started.js';
import {
  ACCOUNT,
  ADA,
  builder,
  pacing,
  serviceFrom,
  theWalletOver,
  VAULT,
  walletRead,
  walletReadsTheVault
} from './vault-operation.test-support.js';
import { ada, chainBuilder, committeeKey, heldByThem, newest, press, sealed } from './vault-secret-run.test-support.js';
import { type VaultCreated } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';

/*
 * The vault's committee and its secret, each held to what the chain shows and never to what the service says alone.
 * A company of one: Ada's wallet signed her records key for her seat, and the chain lists her committee key.
 */
describe("THE VAULT'S COMMITTEE AND ITS SECRET, FROM THE CHAIN", () => {
  describe("A NEW VAULT'S TWO PROPOSALS ARE WRITTEN DOWN BY THE DEVICE THAT RAISES THEM", () => {
    const ADOPTION = {
      proposal: 'a1'.repeat(32),
      payload: 'a2'.repeat(32),
      named: 'a3'.repeat(32),
      salt: 'a4'.repeat(32)
    };
    const VIEWING = '44'.repeat(32);
    const opened = (rec: { sealed: Sealed }) => {
      const envelope = openRecord<{ kind: string; vault: string; sealedPayload: Sealed }>(
        'proposals',
        'acc_1',
        rec.sealed,
        VIEWING
      );
      return {
        envelope,
        body: parseCanonical<Record<string, unknown>>(unseal(envelope.sealedPayload, VIEWING))
      };
    };
    const DAY = 86_400_000;
    /* As the device's builder does: a raise is built only before the deadline its record sets, and each one built is noted. */
    const raiseOrRefuse = (raiseBy: string | undefined, raisedBy: string[]): void => {
      if (raiseBy === undefined || Date.now() >= Number(raiseBy) * 1000)
        throw new Error('the chain takes this raise no more');
      raisedBy.push(raiseBy);
    };
    /* Ada's record of the adoption, written down at `createdAt` and sent then, as the service keeps it. */
    const adasAdoptionAt = (createdAt: string, id = 'prp_writtenEarly'): SealedProposal => {
      const f = signProposalFiling(
        'acc_1',
        {
          id,
          digest: ADOPTION.payload as Hex,
          chainId: ADOPTION.proposal as Hex,
          keyEpoch: 0,
          createdAt,
          sealed: sealGovernanceProposal({
            accountId: 'acc_1',
            viewingKey: VIEWING as Hex,
            kind: 'adopt-vault',
            summary: 'Add a new vault to the company',
            noVault: ADOPTION.named as Hex,
            body: { vault: VAULT as Hex },
            change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: ADOPTION.salt as Hex },
            proposedBy: 'ada'
          })
        },
        '11'.repeat(32) as Hex
      );
      return { ...f, accountId: 'acc_1', status: 'open', approvalCount: 0, txRef: 'T-earlier' };
    };
    // A chain that holds what reaches it: the adoption opens once its raise is relayed, counted as the raiser's approval
    // unless `counted` is false, and Ada's wallet reads nothing more, so each press stops after the adoption.
    const adoptionPress = (
      over: {
        ranOutAfterSend?: boolean;
        open?: boolean;
        adopted?: boolean;
        failSend?: boolean;
        failEnter?: number;
        failCarried?: boolean;
        kept?: SealedProposal[];
        role?: 'limited';
        needed?: number;
        notBelieved?: 'unattested' | 'not-on-the-chain';
        counted?: boolean;
        chainTime?: number | null;
        onTimeRead?: (chain: { open: boolean; approvals: number; adopted: boolean; mine: boolean }) => void;
      } = {}
    ) => {
      const log: string[] = [];
      const chain = { open: over.open ?? false, approvals: 0, adopted: over.adopted ?? false, mine: false };
      const kept = proposalsKeptInATest({
        signingSecret: '11'.repeat(32) as Hex,
        ...(over.failSend === undefined ? {} : { failSend: over.failSend }),
        ...(over.failEnter === undefined ? {} : { failEnter: over.failEnter }),
        ...(over.kept === undefined ? {} : { kept: over.kept }),
        ...(over.role === undefined ? {} : { role: over.role }),
        ...(over.notBelieved === undefined ? {} : { notBelieved: over.notBelieved }),
        ...(over.failCarried === undefined ? {} : { failCarried: over.failCarried }),
        onRaise: (id) => {
          if (id === ADOPTION.proposal) {
            chain.open = true;
            if (over.counted !== false) {
              chain.approvals = 1;
              chain.mine = true;
            }
          }
        }
      });
      const a = { ...ada([null], log), proposals: kept.doors };
      /* The deadline each raise built carried. The chain's time is now unless `chainTime` says otherwise; null is a page that cannot read it. */
      const raisedBy: string[] = [];
      /* With `ranOutAfterSend`, the first read of the block after a step is sent runs out of time, as on stagenet. */
      const base = builder(log);
      const ran = { out: 0, sent: false };
      const b: VaultBuilderClient = {
        ...base,
        chainAtOneBlock: async (i) => {
          if (over.ranOutAfterSend === true && ran.sent && ran.out === 0) {
            ran.out += 1;
            log.push('the read after the send ran out of time');
            throw new ReadRanOutOfTime('The network (chain-at-one-block)');
          }
          return base.chainAtOneBlock(i);
        },
        governedCall: async (i) => {
          log.push(`built ${i.order.circuit}`);
          if (i.order.circuit === 'propose') raiseOrRefuse(i.opened.raiseBy, raisedBy);
          return { tx: `T-${i.order.circuit}` };
        },
        startStanding: async (i) => ({
          standing: {
            adopted: chain.adopted,
            retired: false,
            everStarted: false,
            removals: 0,
            adoption: {
              ...ADOPTION,
              open: chain.open,
              approvals: chain.approvals,
              needed: over.needed ?? 1,
              stale: false,
              ...(i.seat === undefined ? {} : { approvedHere: chain.mine })
            }
          }
        })
      };
      const service = serviceFrom([heldByThem], log, {
        startAccountCall: async (_v, body) => {
          log.push(`sent ${body.call}`);
          ran.sent = true;
          if (body.call === 'approve') {
            chain.approvals = 1;
            chain.mine = true;
          }
          if (body.call === 'adopt') {
            chain.adopted = true;
            chain.open = false;
          }
          return { txRef: 't' };
        },
        startSecret: async () => {
          log.push('sent secret');
          return { txRef: 't' };
        },
        startCopy: async () => {
          log.push('sent copy');
          return { txRef: 't' };
        }
      });
      const chainTime =
        over.chainTime === null
          ? {}
          : {
              chainTime: async () => {
                over.onTimeRead?.(chain);
                return over.chainTime ?? Date.now();
              }
            };
      /* What the last press came to, when it ended without a refusal. */
      let came: VaultCreated | undefined;
      /* A press carrying on the vault, or, given null, creating one. */
      const pressHere = (resume: Hex | null = VAULT as Hex) =>
        createCompanyVault(
          {
            ...pacing,
            ...(over.ranOutAfterSend === true ? { waitMs: 10 * 60_000, everyMs: 6_000 } : {}),
            ...walletReadsTheVault,
            ...a,
            account: ACCOUNT,
            service,
            handOver: theWalletOver(service, kept.takesRaise),
            builder: b,
            ...chainTime
          },
          { resume: resume ?? undefined }
        ).then(
          (r) => {
            came = r;
            return new Error('the press ended without a refusal');
          },
          (x: unknown) => {
            assert(x instanceof Error);
            return x;
          }
        );
      return { press: pressHere, log, kept, chain, ran, raisedBy, came: () => came };
    };

    it('a read that runs out of time right after a step is sent is asked again, and the start goes on when the chain shows the step', async () => {
      const without = adoptionPress();
      const expected = await without.press();
      const t = adoptionPress({ ranOutAfterSend: true });
      const e = await t.press();
      /* RED WHEN: the read after the send that ran out of time stops the start, though the chain then shows the step. */
      expect(t.ran.out).toBe(1);
      expect(t.log.indexOf('the read after the send ran out of time')).toBeGreaterThan(t.log.indexOf('sent adopt'));
      expect(t.chain.adopted).toBe(true);
      expect(e.message).toBe(expected.message);
      expect(t.log.filter((l) => l.startsWith('sent '))).toEqual(['sent adopt']);
    });

    it("a new vault's adoption is written down by the device that raises it, in the same request as its raise", async () => {
      const t = adoptionPress();
      await t.press();
      /* RED WHEN: the adoption is raised with nothing written down, or the service is not told the chain holds the raise, so
       * in a company of one approval it never writes the adoption down as carried out. */
      /* RED WHEN: the adoption the chain carried out is left open in the company's proposals, with no approvals, on every screen. */
      expect(t.kept.log).toEqual([
        'file',
        `entered ${t.kept.kept[0]!.id}`,
        `raise ${t.kept.kept[0]!.id}`,
        `told ${t.kept.kept[0]!.id}`,
        `carried ${t.kept.kept[0]!.id}`
      ]);
      expect(t.kept.kept[0]!.status).toBe('executed');
      expect(t.kept.raised.get(t.kept.kept[0]!.id)).toBe('T-propose');
      expect(t.kept.kept[0]).toMatchObject({
        chainId: ADOPTION.proposal,
        digest: ADOPTION.payload,
        filedBy: { publicKey: signingPublicKeyOf('11'.repeat(32) as Hex) }
      });
      expect(t.kept.bodies[0]).toMatchObject({ salt: ADOPTION.salt });
      expect(t.kept.bodies[0]!.vault).toBeUndefined();
      const { envelope, body } = opened(t.kept.kept[0]!);
      expect(envelope).toMatchObject({ kind: 'adopt-vault', vault: ADOPTION.named });
      expect(body).toMatchObject({ vault: VAULT, __change: { salt: ADOPTION.salt } });
      /* RED WHEN: the raiser sends an approval of its own after a raise the chain counted as one, which the chain refuses. Carried out on the start's own route; the raise never went there. */
      expect(t.log.filter((l) => l.startsWith('sent '))).toEqual(['sent adopt']);
      expect(t.log).not.toContain('built approve');
      expect(t.chain.adopted).toBe(true);
    });

    /* RED WHEN: a chain built before the raise counted (open, no approval) is carried out with no approval, or its approval is not sent before the adoption. */
    it('an adoption raised on a chain that did not count the raise is approved by this seat before it is adopted', async () => {
      const t = adoptionPress({ counted: false });
      await t.press();
      expect(t.log.filter((l) => l.startsWith('sent '))).toEqual(['sent approve', 'sent adopt']);
      expect(t.chain.adopted).toBe(true);
    });

    /* RED WHEN: at two approvals needed the raiser builds or sends a second approval of its own, though the chain holds its raise as its approval, or the start goes on to adopt with one. */
    it('with two approvals needed, a raise that counted leaves the raiser building no approval and the start waiting for the other', async () => {
      const t = adoptionPress({ needed: 2 });
      await t.press();
      expect(t.log.filter((l) => l.startsWith('sent '))).toEqual([]);
      expect(t.log).not.toContain('built approve');
      expect(t.came()).toMatchObject({
        state: 'awaiting-approvals',
        awaiting: { round: 'adoption', approvals: 1, needed: 2 }
      });
      expect(t.chain.adopted).toBe(false);
    });

    it('an adoption the service will not write down as carried out does not stop the start, and a later press writes it down', async () => {
      const first = adoptionPress({ failCarried: true });
      const e = await first.press();
      const id = first.kept.kept[0]!.id;
      /* RED WHEN: a service that will not write the adoption down stops the vault's start, though the chain carried it out. */
      expect(first.kept.log).toEqual(['file', `entered ${id}`, `raise ${id}`, `told ${id}`, `not carried ${id}`]);
      expect(e.message).not.toMatch(/carried out on the chain/);
      expect(first.chain.adopted).toBe(true);
      const again = adoptionPress({ kept: first.kept.kept, adopted: true });
      await again.press();
      /* RED WHEN: the resume of a vault already adopted leaves its adoption open in the company's proposals. */
      expect(again.kept.log).toEqual([`entered ${id}`, `carried ${id}`]);
      expect(again.kept.kept[0]!.status).toBe('executed');
      expect(again.log.filter((l) => l.startsWith('sent '))).toEqual([]);
    });

    it('a limited seat sets up no vault and raises no proposal for one', async () => {
      const fresh = adoptionPress({ role: 'limited' });
      const e = await fresh.press(null);
      /* RED WHEN: a seat whose role may not raise a proposal deploys a vault it cannot start. */
      expect(e.message).toMatch(/your seat's role on this company may not raise proposals/);
      /* RED WHEN: a seat whose role may not raise is refused without a kind, so the page can only say it did not finish. */
      expect(e).toMatchObject({ name: 'VaultNotBuilt', code: 'seat-may-not-raise' });
      expect(fresh.log.filter((l) => l === 'sent deploy' || l.startsWith('build vault'))).toEqual([]);
      const resumed = adoptionPress({ role: 'limited' });
      const r = await resumed.press();
      /* RED WHEN: a limited seat's raise of an adoption is written down or sent. */
      expect(r.message).toMatch(/may not raise proposals/);
      expect(resumed.kept.log).toEqual([]);
      expect(resumed.log.filter((l) => l.startsWith('built'))).toEqual([]);
    });

    it('a seat this device does not believe sets up no vault and raises no proposal for one', async () => {
      for (const notBelieved of ['unattested', 'not-on-the-chain'] as const) {
        const fresh = adoptionPress({ notBelieved });
        const e = await fresh.press(null);
        /* RED WHEN: a seat every device would refuse the records of deploys a vault, or raises its adoption. */
        expect(e.message, notBelieved).toMatch(/your seat is not one this device believes/);
        expect(e, notBelieved).toMatchObject({ name: 'VaultNotBuilt', code: 'seat-not-believed' });
        expect(
          fresh.log.filter((l) => l === 'sent deploy' || l.startsWith('build vault')),
          notBelieved
        ).toEqual([]);
        const resumed = adoptionPress({ notBelieved });
        expect((await resumed.press()).message, notBelieved).toMatch(/your seat is not one this device believes/);
        expect(resumed.kept.log, notBelieved).toEqual([]);
        expect(
          resumed.log.filter((l) => l.startsWith('built')),
          notBelieved
        ).toEqual([]);
      }
    });

    it('a raise written down and not carried to the chain is sent again under the same record, never written twice', async () => {
      const first = adoptionPress({ failSend: true });
      const e = await first.press();
      expect(e.message).toMatch(/raising its adoption was not sent/);
      expect(first.kept.log).toEqual(['file', `entered ${first.kept.kept[0]!.id}`]);
      const again = adoptionPress({ kept: first.kept.kept });
      await again.press();
      /* RED WHEN: the next press writes a second record of the same proposal instead of sending the one there. */
      expect(again.kept.kept).toHaveLength(1);
      expect(again.kept.log).toEqual([
        `raise ${first.kept.kept[0]!.id}`,
        `entered ${first.kept.kept[0]!.id}`,
        `told ${first.kept.kept[0]!.id}`,
        `carried ${first.kept.kept[0]!.id}`
      ]);
      expect(again.chain.adopted).toBe(true);
    });

    it("a set-up raise past its deadline by the chain's time that never landed is withdrawn, then raised again under a new record, and lands", async () => {
      const old = adasAdoptionAt(new Date(Date.now() - 8 * DAY).toISOString());
      const t = adoptionPress({ kept: [old] });
      await t.press();
      const fresh = t.kept.kept[1];
      /* RED WHEN: the press sends the old record's raise again, which the chain refuses for good, so the vault can never be adopted. */
      expect(t.chain.adopted).toBe(true);
      expect(fresh).toMatchObject({ chainId: ADOPTION.proposal, digest: ADOPTION.payload, status: 'executed' });
      expect(Date.parse(fresh!.createdAt)).toBeGreaterThan(Date.parse(old.createdAt));
      /* RED WHEN: the new raise carries the old record's deadline, or another than its own record's. */
      expect(t.raisedBy).toEqual([raiseByOf(fresh!.createdAt, 'governance')]);
      /* RED WHEN: the new record is written down while the old one is still open, so the company holds two proposals for one adoption. */
      expect(t.kept.log).toEqual([
        `withdrawn ${old.id}`,
        'file',
        `entered ${fresh!.id}`,
        `raise ${fresh!.id}`,
        `told ${fresh!.id}`,
        `carried ${fresh!.id}`
      ]);
      expect(t.kept.kept[0]!.status).toBe('cancelled');
      const again = adoptionPress({ kept: t.kept.kept, adopted: true });
      await again.press();
      /* RED WHEN: a later press takes the withdrawn record, under the same identity on the chain, for the adoption's record. */
      expect(again.kept.log).toEqual([`entered ${fresh!.id}`]);
    });

    it('a set-up raise still inside its deadline is sent again under its own record, never withdrawn or raised beside it', async () => {
      const old = adasAdoptionAt(new Date(Date.now() - DAY / 24).toISOString());
      const t = adoptionPress({ kept: [old], chainTime: Date.now() + DAY });
      await t.press();
      /* RED WHEN: a raise that may still land is withdrawn and a second one filed beside it; or judged by the chain's time alone, against this device's clock. */
      expect(t.kept.log).toEqual([`raise ${old.id}`, `entered ${old.id}`, `told ${old.id}`, `carried ${old.id}`]);
      expect(t.kept.kept).toHaveLength(1);
      expect(t.raisedBy).toEqual([raiseByOf(old.createdAt, 'governance')]);
      expect(t.chain.adopted).toBe(true);
    });

    it("a set-up raise past its deadline by this device's clock alone is neither withdrawn nor raised again", async () => {
      const old = adasAdoptionAt(new Date(Date.now() - 8 * DAY).toISOString());
      const behind = adoptionPress({ kept: [old], chainTime: Date.now() - 8 * DAY + DAY / 2 });
      const e = await behind.press();
      /* RED WHEN: a raise the chain may still take, by its own time, is judged dead by this device's clock. */
      expect(e.message).toMatch(
        new RegExp(
          `may still reach the chain until ${new Date(Number(raiseByOf(old.createdAt, 'governance')) * 1000).toISOString()}`,
          'u'
        )
      );
      expect(behind.kept.log).toEqual([]);
      expect(behind.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
      const unread = adoptionPress({ kept: [old], chainTime: null });
      const u = await unread.press();
      /* RED WHEN: a page that cannot read the chain's time withdraws the record on this device's clock. */
      expect(u.message).toMatch(/cannot read the chain's time/u);
      expect(unread.kept.log).toEqual([]);
      expect(unread.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it("one millisecond before its deadline by the chain's time a set-up raise may still land, and at its deadline it can no longer", async () => {
      const old = adasAdoptionAt(new Date(Date.now() - 8 * DAY).toISOString());
      const byMs = Number(raiseByOf(old.createdAt, 'governance')) * 1000;
      const before = adoptionPress({ kept: [old], chainTime: byMs - 1 });
      const e = await before.press();
      /* RED WHEN: a raise is taken for dead while a block before its deadline can still carry it. */
      expect(e.message).toMatch(/may still reach the chain until/u);
      expect(before.kept.log).toEqual([]);
      expect(before.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
      const at = adoptionPress({ kept: [old], chainTime: byMs });
      await at.press();
      /* RED WHEN: a raise is still waited for once the chain's time has reached its deadline, when no block can carry it. */
      expect(at.kept.log[0]).toBe(`withdrawn ${old.id}`);
      expect(at.chain.adopted).toBe(true);
    });

    it('a set-up raise the chain shows only once its time is read is neither withdrawn nor raised again', async () => {
      const old = adasAdoptionAt(new Date(Date.now() - 8 * DAY).toISOString());
      const t = adoptionPress({
        kept: [old],
        onTimeRead: (chain) => {
          chain.open = true;
          chain.approvals = 1;
        }
      });
      const e = await t.press();
      /* RED WHEN: whether the chain holds the raise is judged only from a read made before its time, so one that landed between the two is withdrawn. */
      expect(e.message).toMatch(
        new RegExp(`the chain now shows the vault's adoption written down as ${old.id} raised`, 'u')
      );
      expect(t.kept.log).toEqual([]);
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
    });

    it('a record left unentered is entered on the next press, once the chain holds it, without being sent again', async () => {
      const first = adoptionPress();
      await first.press();
      const id = first.kept.kept[0]!.id;
      const refused = adoptionPress({ kept: first.kept.kept, adopted: true, failEnter: 1 });
      await refused.press();
      /* RED WHEN: a record written down and raised whose entry is refused stops the vault's start. */
      expect(refused.kept.log).toEqual([`not entered ${id}`]);
      expect(refused.chain.adopted).toBe(true);
      const again = adoptionPress({ kept: first.kept.kept, adopted: true });
      await again.press();
      /* RED WHEN: the record is looked for only while the chain does not hold the proposal yet. */
      expect(again.kept.log).toEqual([`entered ${id}`]);
      expect(again.log.filter((l) => l.startsWith('built'))).toEqual([]);
    });

    it("a raise written down by a seat this device does not believe filed it is not sent under that record: its deadline is not the service's to set", async () => {
      const theirs = proposalsKeptInATest({ signingSecret: '55'.repeat(32) as Hex });
      const sealedBy = await theirs.doors.service.file('acc_1', {
        entries: [],
        proposal: signProposalFiling(
          'acc_1',
          {
            id: 'prp_aaaaaaaaaaaa',
            digest: ADOPTION.payload as Hex,
            chainId: ADOPTION.proposal as Hex,
            keyEpoch: 0,
            createdAt: new Date(0).toISOString(),
            sealed: sealGovernanceProposal({
              accountId: 'acc_1',
              viewingKey: VIEWING as Hex,
              kind: 'adopt-vault',
              summary: 'Add a new vault to the company',
              noVault: ADOPTION.named as Hex,
              body: { vault: VAULT as Hex },
              change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: ADOPTION.salt as Hex },
              proposedBy: 'bo'
            })
          },
          '55'.repeat(32) as Hex
        ),
        salt: ADOPTION.salt
      });
      const t = adoptionPress({ kept: theirs.kept });
      const e = await t.press();
      /*
       * RED WHEN: a raise is sent under a record no seat of the company is believed to have filed: its createdAt, which
       * sets the raise's deadline, would then be whatever the service chose.
       */
      expect(e.message).toMatch(
        new RegExp(
          `hold a record, ${sealedBy.id}, under the identity of the vault's adoption that no seat of the company is believed to have written down`,
          'u'
        )
      );
      expect(e.message).toMatch(
        /Ask the signer who wrote it down to open the company so their device enters it, then press again/u
      );
      expect(t.kept.log).toEqual([]);
      expect(t.log.filter((l) => l.startsWith('built') || l.startsWith('sent '))).toEqual([]);
      expect(t.kept.kept).toHaveLength(1);
    });

    /* A record of the adoption as Ada's seat signs it, over `digest`, or with the signature of another record. */
    const ownRecord = (over: { digest?: string; signatureOf?: string } = {}): SealedProposal => {
      const sign = (id: string, digest: string) =>
        signProposalFiling(
          'acc_1',
          {
            id,
            digest: digest as Hex,
            chainId: ADOPTION.proposal as Hex,
            keyEpoch: 0,
            createdAt: new Date(0).toISOString(),
            sealed: sealGovernanceProposal({
              accountId: 'acc_1',
              viewingKey: VIEWING as Hex,
              kind: 'adopt-vault',
              summary: 'Add a new vault to the company',
              noVault: ADOPTION.named as Hex,
              body: { vault: VAULT as Hex },
              change: { asset: NO_ASSET, amount: 0n, batchDigest: '00'.repeat(32) as Hex, salt: ADOPTION.salt as Hex },
              proposedBy: 'ada'
            })
          },
          '11'.repeat(32) as Hex
        );
      const f = sign('prp_forgedAAAAAA', over.digest ?? ADOPTION.payload);
      const signature =
        over.signatureOf === undefined
          ? f.filedBy.signature
          : sign('prp_otherAAAAAAA', over.signatureOf).filedBy.signature;
      return { ...f, filedBy: { ...f.filedBy, signature }, accountId: 'acc_1', status: 'open', approvalCount: 0 };
    };

    it("a record under a setup proposal's identity that the company could not have written down is neither entered nor raised under", async () => {
      for (const [why, forged] of [
        ['its signature is not over it', ownRecord({ signatureOf: 'c4'.repeat(32) })],
        ['it is over another payload', ownRecord({ digest: 'c5'.repeat(32) })]
      ] as const) {
        for (const open of [false, true]) {
          const t = adoptionPress({ kept: [forged], open });
          const e = await t.press();
          /* RED WHEN: a record carrying this device's key, and not one it could have filed for this proposal, is entered or raised under. */
          expect(e.message, why).toMatch(
            /hold a record, prp_forgedAAAAAA, under the identity of the vault's adoption that is not a record of it/
          );
          expect(t.kept.log, why).toEqual([]);
          expect(
            t.log.filter((l) => l.startsWith('built') || l.startsWith('sent ')),
            why
          ).toEqual([]);
        }
      }
    });

    it('a setup proposal the chain holds that a press cannot leave written down is said, and the start carries on', async () => {
      const refused = adoptionPress({ open: true, needed: 2 });
      refused.kept.doors.service.file = async () => {
        throw new Error('a proposal open for the same change is already written down');
      };
      await refused.press();
      /* RED WHEN: a setup proposal the chain holds stays unrecorded and the press says nothing of it. */
      expect(refused.came()?.state).toBe('awaiting-approvals');
      expect(refused.came()?.said).toEqual([
        expect.stringMatching(
          /^The vault's adoption is on the chain and is not written down in the company's records yet: a proposal open for the same change is already written down\./
        )
      ]);
      /* RED WHEN: a proposal left unwritten is said only as an English sentence, with no kind the page can word. */
      expect(refused.came()?.saidCodes).toEqual(['proposal-not-written-down']);
      expect(refused.log.filter((l) => l.startsWith('sent '))).toEqual(['sent approve']);
      const theirs = proposalsKeptInATest({ signingSecret: '55'.repeat(32) as Hex });
      await theirs.doors.service.file('acc_1', {
        entries: [],
        proposal: signProposalFiling(
          'acc_1',
          {
            id: 'prp_bbbbbbbbbbbb',
            digest: ADOPTION.payload as Hex,
            chainId: ADOPTION.proposal as Hex,
            keyEpoch: 0,
            createdAt: new Date(0).toISOString(),
            sealed: ownRecord().sealed
          },
          '55'.repeat(32) as Hex
        ),
        salt: ADOPTION.salt
      });
      const carried = adoptionPress({ open: true, needed: 2, kept: theirs.kept });
      await carried.press();
      /* RED WHEN: another seat's record no device believes yet is left as it is and nothing is said. */
      expect(carried.came()?.said).toEqual([
        expect.stringMatching(/written down by another signer, and is believed once that signer's device enters it/)
      ]);
      expect(carried.came()?.saidCodes).toEqual(['proposal-not-written-down']);
      const written = adoptionPress({ open: true, needed: 2 });
      await written.press();
      expect(written.came()?.said).toBeUndefined();
      /* RED WHEN: a press that left nothing unwritten carries a kind for something it did not say. */
      expect(written.came()?.saidCodes).toBeUndefined();
    });

    it('approving and adopting read no proposal record, so a service that withholds them stops no step after the raise', async () => {
      const t = adoptionPress({ open: true });
      t.kept.doors.service.sealedProposals = async () => {
        throw new Error("the service withheld the company's proposals");
      };
      await t.press();
      /* RED WHEN: the start stops because the company's proposals could not be read, where it needs nothing from them. A round raised by another seat, so the chain holds no approval of this one's. */
      expect(t.log.filter((l) => l.startsWith('sent '))).toEqual(['sent approve', 'sent adopt']);
      expect(t.chain.adopted).toBe(true);
    });

    /* A first secret run's identity and payload over its window: another window, another identity. */
    const runOver = (w: { readonly opensAt: string; readonly closesAt: string }) => ({
      proposal: createHash('sha256').update(`run ${w.opensAt} ${w.closesAt}`).digest('hex'),
      payload: createHash('sha256').update(`payload ${w.opensAt} ${w.closesAt}`).digest('hex')
    });
    // The first secret's run opens when its raise is built, counted as the raiser's approval unless `counted` is false,
    // and the secret is set when the secret transaction is sent.
    const secretPress = async (
      over: {
        counted?: boolean;
        needed?: number;
        records?: SealedProposal[];
        onTimeRead?: (chain: {
          run: boolean;
          approvals: number;
          window: { opensAt: string; closesAt: string } | null;
        }) => void;
      } = {}
    ) => {
      const log: string[] = [];
      const chain = {
        run: false,
        approvals: 0,
        set: false,
        mine: false,
        copied: false,
        window: null as { opensAt: string; closesAt: string } | null
      };
      const raisedBy: string[] = [];
      const kept = proposalsKeptInATest({
        signingSecret: '11'.repeat(32) as Hex,
        ...(over.records === undefined ? {} : { kept: over.records })
      });
      const a = { ...ada([walletRead(committeeKey)], log), proposals: kept.doors };
      const base = chainBuilder(log, {})();
      const b: VaultBuilderClient = {
        ...base,
        governedCall: async (i) => {
          log.push(`built ${i.order.circuit}`);
          if (i.order.circuit === 'propose') {
            raiseOrRefuse(i.opened.raiseBy, raisedBy);
            const w = 'run' in i.order ? i.order.run : undefined;
            chain.window =
              over.records === undefined || w === undefined
                ? null
                : { opensAt: String(w.opensAt), closesAt: String(w.closesAt) };
            chain.run = true;
            chain.approvals = over.counted === false ? 0 : 1;
            chain.mine = over.counted !== false;
          }
          return { tx: `T-${i.order.circuit}` };
        },
        startStanding: async (i) => {
          const s = await base.startStanding(i);
          const sec = s.standing.secret;
          if (sec === undefined) return s;
          /* Given records, the run's identity is made from its window, as the account's circuits make it. */
          const raise =
            over.records === undefined || i.window === undefined
              ? {}
              : {
                  raise: {
                    ...runOver(i.window),
                    named: 'b9'.repeat(32),
                    salt: 'ba'.repeat(32),
                    opensAt: i.window.opensAt,
                    closesAt: i.window.closesAt
                  }
                };
          return {
            ...s,
            standing: {
              ...s.standing,
              secret: {
                ...sec,
                ...raise,
                set: chain.set,
                written: [chain.copied],
                started: chain.copied,
                run: chain.run
                  ? {
                      proposal: 'b7'.repeat(32),
                      payload: 'b8'.repeat(32),
                      named: 'b9'.repeat(32),
                      salt: 'ba'.repeat(32),
                      open: true,
                      approvals: chain.approvals,
                      needed: over.needed ?? 1,
                      stale: false,
                      opensAt: '1',
                      closesAt: '2',
                      inWindow: true,
                      beforeARemoval: false,
                      ...(chain.window === null ? {} : { ...runOver(chain.window), ...chain.window }),
                      ...(i.seat === undefined ? {} : { approvedHere: chain.mine })
                    }
                  : null
              }
            }
          };
        },
        setNonceSecret: async () => {
          log.push('built set');
          return { tx: 'S' };
        },
        writeSecretCopy: async () => ({ tx: 'C' })
      };
      const service = serviceFrom([heldByThem], log, {
        startAccountCall: async (_v, body) => {
          log.push(`sent ${body.call}`);
          if (body.call === 'approve') {
            chain.approvals += 1;
            chain.mine = true;
          }
          return { txRef: 't' };
        },
        startSecret: async () => {
          log.push('sent secret');
          chain.set = true;
          return { txRef: 't' };
        },
        startCopy: async () => {
          log.push('sent copy');
          chain.copied = true;
          return { txRef: 't' };
        }
      });
      const wallet = theWalletOver(service, kept.takesRaise);
      /* Each call as the wallet was handed it, before this test's chain takes it. */
      const handed: string[] = [];
      let came: VaultCreated | undefined;
      await createCompanyVault(
        {
          ...pacing,
          ...walletReadsTheVault,
          ...a,
          account: ACCOUNT,
          service,
          handOver: {
            ...wallet,
            toChain: async (tx, call) => {
              handed.push(`${call.kind} ${call.circuit} on ${call.contract}`);
              await wallet.toChain(tx, call);
            }
          },
          builder: b,
          chainTime: async () => {
            over.onTimeRead?.(chain);
            return Date.now();
          }
        },
        { resume: VAULT }
      ).then(
        (r) => {
          came = r;
        },
        () => undefined
      );
      return {
        log,
        kept,
        handed,
        raisedBy,
        sent: log.filter((l) => l.startsWith('sent ') && l !== 'sent copy'),
        came: () => came
      };
    };
    /* Ada's record of the first secret run over the window opened ten minutes before `createdAt`, written down and sent then. */
    const runWindowAt = (createdAt: string) => {
      const at = BigInt(Math.floor(Date.parse(createdAt) / 1000));
      return { opensAt: String(at - 600n), closesAt: String(at + 14n * 86_400n) };
    };
    const adasRunAt = (createdAt: string, id = 'prp_runWrittenAa'): SealedProposal => {
      const w = runWindowAt(createdAt);
      const r = runOver(w);
      const f = signProposalFiling(
        'acc_1',
        {
          id,
          digest: r.payload as Hex,
          chainId: r.proposal as Hex,
          keyEpoch: 0,
          createdAt,
          sealed: sealVaultSecretProposal({
            accountId: 'acc_1',
            viewingKey: VIEWING as Hex,
            summary: 'Finish setting up a new vault',
            run: { vault: VAULT as Hex, root: 'b5'.repeat(32) as Hex, payees: '1', ...w },
            change: {
              asset: 'b6'.repeat(32),
              amount: 0n,
              batchDigest: '00'.repeat(32) as Hex,
              salt: 'ba'.repeat(32) as Hex
            },
            proposedBy: 'ada'
          })
        },
        '11'.repeat(32) as Hex
      );
      return { ...f, accountId: 'acc_1', status: 'open', approvalCount: 0, txRef: 'T-earlier' };
    };
    const runsOf = (t: { kept: { kept: SealedProposal[] } }) =>
      t.kept.kept.filter((r) => r.chainId !== ADOPTION.proposal);

    // Two runs of one first secret open at once, one raised before a removal and one after; the chain lists their
    // windows in `order`, and the circuits report the run under the window asked about (`runFor`).
    const twoRunsPress = async (order: 'before-first' | 'after-first') => {
      const log: string[] = [];
      const createdAt = new Date(Date.now() - DAY / 24).toISOString();
      const w1 = { opensAt: '10', closesAt: String(Math.floor(Date.now() / 1000) + 86_400) };
      const w2 = runWindowAt(createdAt);
      const r1 = runOver(w1).proposal;
      const r2 = runOver(w2).proposal;
      const kept = proposalsKeptInATest({
        signingSecret: '11'.repeat(32) as Hex,
        kept: [{ ...adasRunAt(createdAt), raisedAt: createdAt }]
      });
      const a = { ...ada([walletRead(committeeKey)], log), proposals: kept.doors };
      const base = chainBuilder(log, {})();
      const approvals: Record<string, number> = { [r1]: 1, [r2]: 1 };
      let set = false;
      let copied = false;
      const runOf = (w: { opensAt: string; closesAt: string }, before: boolean, seat: boolean) => ({
        ...runOver(w),
        named: 'b9'.repeat(32),
        salt: 'ba'.repeat(32),
        open: true,
        approvals: approvals[runOver(w).proposal]!,
        needed: 2,
        stale: false,
        ...w,
        inWindow: true,
        beforeARemoval: before,
        ...(seat ? { approvedHere: approvals[runOver(w).proposal]! > 1 } : {})
      });
      const b: VaultBuilderClient = {
        ...base,
        governedCall: async (i) => {
          log.push(`built ${i.order.circuit} ${String((i.order as { proposal?: unknown }).proposal ?? '')}`);
          if (i.order.circuit === 'approve') approvals[String((i.order as { proposal: unknown }).proposal)]! += 1;
          return { tx: `T-${i.order.circuit}` };
        },
        startStanding: async (i) => {
          const s = await base.startStanding(i);
          const sec = s.standing.secret;
          if (sec === undefined) return s;
          const runs =
            order === 'before-first'
              ? [runOf(w1, true, i.seat !== undefined), runOf(w2, false, i.seat !== undefined)]
              : [runOf(w2, false, i.seat !== undefined), runOf(w1, true, i.seat !== undefined)];
          const raise =
            i.window === undefined
              ? {}
              : {
                  raise: {
                    ...runOver(i.window),
                    named: 'b9'.repeat(32),
                    salt: 'ba'.repeat(32),
                    opensAt: i.window.opensAt,
                    closesAt: i.window.closesAt
                  }
                };
          return {
            ...s,
            standing: {
              ...s.standing,
              secret: {
                ...sec,
                ...raise,
                set,
                written: [copied],
                started: copied,
                landed: runs.map((r) => r.proposal),
                run: set ? null : runFor(runs, i.window === undefined ? undefined : (runOver(i.window).proposal as Hex))
              }
            }
          };
        },
        setNonceSecret: async (i) => {
          log.push(`built set ${i.proposal}`);
          return { tx: 'S' };
        },
        writeSecretCopy: async () => ({ tx: 'C' })
      };
      const service = serviceFrom([heldByThem], log, {
        startAccountCall: async () => ({ txRef: 't' }),
        startSecret: async () => {
          set = true;
          return { txRef: 't' };
        },
        startCopy: async () => {
          copied = true;
          return { txRef: 't' };
        }
      });
      await createCompanyVault(
        {
          ...pacing,
          ...walletReadsTheVault,
          ...a,
          account: ACCOUNT,
          service,
          handOver: theWalletOver(service, kept.takesRaise),
          builder: b,
          chainTime: async () => Date.now()
        },
        { resume: VAULT }
      ).catch(() => undefined);
      return { log: log.filter((l) => l.startsWith('built ')), r1, r2 };
    };

    it('with a run raised before a removal open beside the one raised after it, in either ledger order, the later is approved and set and nothing else', async () => {
      for (const order of ['before-first', 'after-first'] as const) {
        const t = await twoRunsPress(order);
        /* RED WHEN: the run the ledger lists first is read, so the one raised before the removal is approved or set (V12), or yet another is raised (V11). */
        expect(t.log, order).toEqual([`built approve ${t.r2}`, `built set ${t.r2}`]);
      }
    });

    it('a first secret run still inside its deadline is sent again under its own record, and no second run is raised beside it', async () => {
      const old = adasRunAt(new Date(Date.now() - DAY / 24).toISOString());
      const t = await secretPress({ records: [old] });
      /* RED WHEN: a press raises a run over a new window while the one written down before may still land, so two runs set up one vault. */
      expect(runsOf(t).map((r) => r.id)).toEqual([old.id]);
      expect(t.kept.log.filter((l) => l.startsWith('raise ') || l.startsWith('withdrawn'))).toEqual([
        `raise ${old.id}`
      ]);
      expect(t.raisedBy).toEqual([raiseByOf(old.createdAt, 'run')]);
      expect(t.sent).toEqual(['sent secret']);
      expect(runsOf(t)[0]!.status).toBe('executed');
    });

    it('a first secret run the chain shows only once its time is read is not withdrawn, and no second run is raised beside it', async () => {
      const createdAt = new Date(Date.now() - 2 * DAY).toISOString();
      const old = adasRunAt(createdAt);
      const t = await secretPress({
        records: [old],
        onTimeRead: (chain) => {
          chain.run = true;
          chain.approvals = 1;
          chain.window = runWindowAt(createdAt);
        }
      });
      /* RED WHEN: a run that landed between the start's read of the chain and its read of the chain's time is withdrawn and a second run raised beside it. */
      expect(runsOf(t).map((r) => [r.id, r.status])).toEqual([[old.id, 'open']]);
      expect(t.kept.log.filter((l) => l.startsWith('withdrawn') || l.startsWith('raise '))).toEqual([]);
      expect(t.log).not.toContain('built propose');
    });

    it("a first secret run past its deadline by the chain's time that never landed is passed over, never withdrawn, and a new one is raised and counted", async () => {
      const old = adasRunAt(new Date(Date.now() - 2 * DAY).toISOString());
      const t = await secretPress({ records: [old] });
      const fresh = runsOf(t).find((r) => r.id !== old.id);
      /* RED WHEN: a dead run's record is withdrawn, which only its filer can do, so a record left by a signer who has gone would hold the vault's secret up. */
      expect(t.kept.log.filter((l) => l.startsWith('withdrawn'))).toEqual([]);
      expect(t.raisedBy).toEqual([raiseByOf(fresh!.createdAt, 'run')]);
      /* Left open while the new run is raised, it is closed with it once the vault holds the secret both name. */
      expect(runsOf(t).map((r) => [r.id, r.status])).toEqual([
        [old.id, 'executed'],
        [fresh!.id, 'executed']
      ]);
      /* RED WHEN: the dead record is sent again or entered as though it were a proposal still standing. */
      expect(t.kept.log.filter((l) => l.endsWith(old.id) && !l.startsWith('carried'))).toEqual([]);
      expect(t.sent).toEqual(['sent secret']);
    });

    it("the raise, the approval, the secret and its sealed copy each go from the person's wallet, the raise under a record filed before it", async () => {
      const t = await secretPress({ counted: false });
      /* RED WHEN: a step of the vault's start is sent as anything but the call it is, or the copy is not sent. */
      expect(t.handed).toEqual([
        `account-call propose on ${ACCOUNT}`,
        `account-call approve on ${ACCOUNT}`,
        `vault-secret setNonceSecret on ${VAULT}`,
        `vault-copy writeSecretCopy on ${VAULT}`
      ]);
      const raised = t.kept.kept.at(-1)!.id;
      /* RED WHEN: the raise leaves the wallet before its record is filed, so a raise that lands names nothing the company holds. */
      expect(t.kept.log.slice(t.kept.log.lastIndexOf('file'), t.kept.log.lastIndexOf('file') + 3)).toEqual([
        'file',
        `entered ${raised}`,
        `raise ${raised}`
      ]);
    });

    /* RED WHEN: the raiser of the first secret run sends an approval of its own after a raise the chain counted as one, which the chain refuses. */
    it('a first secret run whose raise the chain counted goes straight to setting the secret, with no approval of its own', async () => {
      const t = await secretPress();
      expect(t.sent).toEqual(['sent secret']);
      expect(t.log).toContain('built propose');
      expect(t.log).toContain('built set');
      expect(t.log).not.toContain('built approve');
    });

    it('a first secret run the start carried out is written down as carried out once the chain shows the vault started', async () => {
      const t = await secretPress();
      const rec = t.kept.kept.find((r) => r.chainId === 'b7'.repeat(32));
      /* RED WHEN: a vault's first secret run stays open in the company's records after its secret is set. */
      expect(rec?.status).toBe('executed');
      expect(t.kept.log.filter((l) => l.startsWith('carried'))).toEqual([
        `carried ${t.kept.kept[0]!.id}`,
        `carried ${rec!.id}`
      ]);
    });

    /* RED WHEN: a first secret run on a chain that did not count the raise is carried out with no approval, or its approval is not sent first. */
    it('a first secret run raised on a chain that did not count the raise is approved by this seat before the secret is set', async () => {
      const t = await secretPress({ counted: false });
      expect(t.sent).toEqual(['sent approve', 'sent secret']);
    });

    /* RED WHEN: with two approvals needed the raiser builds or sends a second approval, though the chain holds its raise as its approval, or sets the secret on one. */
    it('with two approvals needed, a counted first secret raise builds no approval and waits for the other', async () => {
      const t = await secretPress({ needed: 2 });
      expect(t.sent).toEqual([]);
      expect(t.log).not.toContain('built approve');
      expect(t.log).not.toContain('built set');
      expect(t.came()).toMatchObject({
        state: 'awaiting-approvals',
        awaiting: { round: 'first-secret', approvals: 1, needed: 2 }
      });
    });

    it("a vault's first secret run is written down with each reader's own sealed copy, and without the secret it sets", async () => {
      const log: string[] = [];
      const kept = proposalsKeptInATest({ signingSecret: '11'.repeat(32) as Hex });
      const a = { ...ada([walletRead(committeeKey)], log), proposals: kept.doors };
      const service = serviceFrom([heldByThem], log);
      const base = chainBuilder(log, {})();
      /* The run as the device makes it: its nonce, details and commitment beside the copies; only the copies go in the record. */
      const MADE = { nonce: 'c1'.repeat(32), details: 'c2'.repeat(32), commitment: 'c3'.repeat(32) };
      const b: VaultBuilderClient = {
        ...base,
        governedCall: async (i) => {
          log.push(`built ${i.order.circuit}`);
          return { tx: `T-${i.order.circuit}` };
        },
        startStanding: async (i) => {
          const s = await base.startStanding(i);
          return s.run === undefined ? s : { ...s, run: { ...s.run, ...MADE } };
        }
      };
      await createCompanyVault(
        { ...pacing, ...walletReadsTheVault, ...a, account: ACCOUNT, service, builder: b },
        { resume: VAULT }
      ).catch((x) => x);
      const secret = (await newest(a)).secret;
      /* The adoption the chain already holds is written down first; then the run, before its raise leaves. */
      expect(kept.log.filter((l) => l.startsWith('file'))).toEqual(['file', 'file']);
      const rec = kept.kept[1]!;
      expect(rec).toMatchObject({ chainId: 'b7'.repeat(32), digest: 'b8'.repeat(32) });
      /* The run's identity names the vault it is for, which the service holds to the signed identity. */
      expect(kept.bodies[1]).toMatchObject({ salt: 'ba'.repeat(32), vault: 'b9'.repeat(32) });
      const { envelope, body } = opened(rec);
      /* RED WHEN: the record is sealed with the secret or what the run was made of, which every reader of the company's proposals opens. */
      const everything = JSON.stringify({ envelope, body }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
      expect(everything).not.toContain(secret.slice(0, 16));
      for (const made of Object.values(MADE)) expect(everything).not.toContain(made);
      /* RED WHEN: the record leaves out what its identity on the chain is made from, or a reader's sealed copy, so no other device can approve or set it. */
      expect(envelope).toMatchObject({ kind: 'vault-secret', vault: VAULT });
      expect(body).toEqual({
        vault: VAULT,
        root: 'b5'.repeat(32),
        payees: '1',
        opensAt: '1',
        closesAt: '2',
        copies: [{ reader: a.mine, parts: sealed(secret, a.mine) }],
        __change: { asset: 'b6'.repeat(32), amount: 0n, batchDigest: '00'.repeat(32), salt: 'ba'.repeat(32) }
      });
      /* The copy in the record opens only with its reader's own key, to the secret the run sets. */
      const copy: unknown = Array.isArray(body.copies) ? body.copies[0] : undefined;
      assert(typeof copy === 'object' && copy !== null && 'parts' in copy && Array.isArray(copy.parts));
      expect(
        ADA.open(
          VAULT as Hex,
          copy.parts.map((p: string) => fromHex(p))
        )
      ).toBe(secret);
    });

    it('a first secret run the chain holds with no record behind it is written down on the next press, and not raised again', async () => {
      const log: string[] = [];
      const kept = proposalsKeptInATest({ signingSecret: '11'.repeat(32) as Hex });
      const a = { ...ada([walletRead(committeeKey)], log), proposals: kept.doors };
      const raised = startNonceSecret(VAULT, [readerOf(ADA)]);
      await a.records('nonce-secret').put(VAULT, raised);
      const S = openNonceSecrets(raised, VAULT, ADA).secrets[0]!;
      await press(a, log, { openRunFor: S });
      /* RED WHEN: a first secret run is written down only when this device raises it, so one the chain holds stays unrecorded. */
      expect(kept.kept.map((r) => r.chainId)).toEqual(['a1'.repeat(32), 'b1'.repeat(32)]);
      expect(kept.bodies[1]).toMatchObject({ salt: 'b4'.repeat(32), vault: 'b3'.repeat(32) });
      expect(kept.log).toEqual([
        'file',
        `entered ${kept.kept[0]!.id}`,
        `carried ${kept.kept[0]!.id}`,
        'file',
        `entered ${kept.kept[1]!.id}`
      ]);
      expect(log).not.toContain('built propose');
    });
  });
});
