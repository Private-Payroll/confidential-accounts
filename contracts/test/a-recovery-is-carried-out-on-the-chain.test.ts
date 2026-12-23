/* A recovery of the company's record anchor carried out from a signer's device and applied by the chain: it lands,
 * or, beaten by another anchor, lands in the fallible section having written nothing. No proof is made. */

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { assetIdBytes, NO_ASSET } from 'vaults-core/core/assets.js';
import { commit, type Hex } from 'vaults-core/core/crypto.js';
import { EMPTY_HEAD } from 'vaults-core/midnight/record-manifest.js';
import { refusalForProven } from 'vaults-core/wiring/proven-submission.js';
import { proposalFileRead, proposalFileText, raiseFromTheChain } from 'vaults-web-shared/governance-from-the-chain.js';
import type {
  GovernanceOnTheWire,
  GovernedCallOrder,
  SignerMaterial
} from 'vaults-web-shared/governed-call-builder.js';
import {
  approveRecoveryHere,
  carryOutRecoveryHere,
  raiseRecoveryHere,
  type RecoveryDoors,
  RecoveryNotCarriedOut
} from 'vaults-web-shared/records-recovered-here.js';
import { workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import type { AccountCallChainOnTheWire } from 'vaults-web-shared/vault-worker-client.js';
import { beforeEach, describe, expect, it } from 'vitest';

import * as accountModule from '../managed/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { type AnyTransaction, Chain } from './a-chain-of-one-transaction-a-block.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { inviteeSeatCall } from './an-invitee-takes-the-seat.js';
import { ACCOUNT_KEYS, keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { accountDeployOf, invitedAddressCommitmentOf, invitedAddressFor, privateStateFor } from './simulator.js';
import { callsTheProductBuilds } from './the-calls-the-product-builds.js';

const NET = 'undeployed';
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const INDEXER = { indexerUri: 'https://indexer.invalid/api', indexerWsUri: 'wss://indexer.invalid/ws' };
const COMPANY_ID = 'acct_recovered_on_the_chain';

/** One step of the account's history, as the indexer records each call: its state after the block, and its transaction's result. */
interface Step {
  readonly kind: 'deploy' | 'call';
  readonly transaction: string;
  readonly state: Uint8Array;
  readonly block: { readonly height: number; readonly at: number };
  readonly entryPoint?: string;
  readonly succeeded: boolean;
}

/** The circuits a transaction calls, as the ledger lays its intents out. */
const callsIn = (tx: AnyTransaction): string[] =>
  [...(tx.intents?.values() ?? [])].flatMap((intent) =>
    intent.actions.flatMap((a) =>
      'entryPoint' in a
        ? [a.entryPoint instanceof Uint8Array ? new TextDecoder().decode(a.entryPoint) : a.entryPoint]
        : []
    )
  );

/** The ledger's own state machine, keeping the account's history as the indexer records it: each call with its
 * transaction's result, a partly landed transaction included. */
class ChainWithHistory extends Chain {
  height = 0;
  readonly steps: Step[] = [];

  applyBlock(tx: AnyTransaction, account?: string): { type: string; error: string } {
    const { next, result, now } = this.nextBlock(tx);
    const type = String(result.type);
    if (type === 'success' || type === 'partialSuccess') {
      this.state = next.postBlockUpdate(now);
      this.height += 1;
      if (account !== undefined) {
        const state = this.contract(account).serialize();
        const block = { height: this.height, at: now.getTime() };
        const transaction = this.height.toString(16).padStart(64, '0');
        for (const entryPoint of callsIn(tx))
          this.steps.push({ kind: 'call', transaction, state, block, entryPoint, succeeded: type === 'success' });
      }
    }
    return { type, error: String(result.error ?? '') };
  }
}

/* The account's verifier keys, which only a full compile produces; the job that builds them runs this file by name. */
const KEYS = keysOnDisk([ACCOUNT_KEYS]);
const KEYS_ON_DISK = provingKeysHere(['account']);
if (!KEYS_ON_DISK) console.log(`  NOT CHECKED HERE: no recovery was carried out on the chain, because ${KEYS.why}`);

describe.skipIf(!KEYS_ON_DISK)(
  "A RECOVERY CARRIED OUT ON THE CHAIN FROM A SIGNER'S DEVICE [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    let chain: ChainWithHistory;
    let company: string;
    let founder: AccountPrivateState;
    /** What the chain did with each transaction the service was handed, in order. */
    let results: { circuits: string[]; type: string; error: string }[];
    const accountZk = new NodeZkConfigProvider(new URL('../managed', import.meta.url).pathname);
    const accountCompiled = CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    );
    /* What the worker proves is handed back unproven: the chain here checks no proof. */
    const client = aWorkerInThisProcess(
      async () =>
        workerDepsWith({
          contracts: callsTheProductBuilds(),
          accountCompiled,
          accountZkConfig: accountZk,
          accountTree: {
            StateBoundedMerkleTree: runtime.StateBoundedMerkleTree,
            CompactTypeBytes: runtime.CompactTypeBytes,
            CompactTypeMerkleTreeDigest: runtime.CompactTypeMerkleTreeDigest
          },
          prove: async (unproven: Provable) => unproven,
          /* The indexer the wallet names: the account's history as the chain applied it. */
          historyAt: () => ({
            latest: async () => chain.steps[chain.steps.length - 1]!.transaction,
            of: async () => [...chain.steps]
          })
        }),
      NET
    );
    const material = (s: AccountPrivateState): SignerMaterial => ({
      signingSecret: hex(s.secretKey),
      blinding: hex(s.blinding),
      scope: hex(s.scope)
    });
    /* What a call to the account is built on, as the wallet's indexer holds it now. */
    const callState = (): AccountCallChainOnTheWire => ({
      blockHash: '00'.repeat(32),
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });
    const onChain = () => client.anchorsOnChain({ account: company, indexer: INDEXER });
    const headNow = async () => (await onChain()).landed.at(-1)?.head ?? EMPTY_HEAD;
    /** What the device sent, read by the service's own reader and check. */
    const read = (tx: string) => {
      const t = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        Buffer.from(tx, 'base64')
      );
      const refusal = refusalForProven(t, company);
      if (refusal !== null) throw new Error(`the service refused it: ${refusal}`);
      return t;
    };
    /** The service sending what it is handed: applied by the chain as its own block. */
    const sent = (tx: string): void => {
      const t = read(tx);
      const r = chain.applyBlock(t, company);
      results.push({ circuits: callsIn(t), ...r });
      if (r.type === 'failure') throw new Error(`the chain refused it: ${r.error}`);
    };
    /** One anchor of the founding seat's, moving the head on from the one the chain holds by `batch`. */
    const anchorOnce = async (batch: string) => {
      const { now } = await onChain();
      const { tx } = await client.anchor({
        account: company,
        material: material(founder),
        chain: callState(),
        previous: await headNow(),
        batch,
        held: now
      });
      sent(tx);
    };
    /** Where the founding seat's device's own read stands: the first batch checked, the second's header given by nobody. */
    let reached: { seq: number; head: Hex; root: Hex; dirVersion: number };
    const doorsWith = (send: RecoveryDoors['send']): RecoveryDoors => ({
      accountId: COMPANY_ID,
      account: company,
      material: material(founder),
      indexer: INDEXER,
      builder: { ...client, accountCallChain: async () => callState() },
      send,
      read: async () => ({ reached, stop: { stop: 'not-given', seq: reached.seq + 1, what: 'its header' } }),
      onChain,
      headers: treeKeptInMemory().headers,
      window: async () => null,
      watch: { everyMs: 1000, withinMs: 3000, sleep: () => Promise.resolve() }
    });
    /** A recovery raised from the founding seat's device, whose raise is that seat's approval (the chain counts 1 and the seat's own `approve` is refused): the file, handed over as text. */
    const raised = async (doors: RecoveryDoors) => {
      const { file } = await raiseRecoveryHere(doors, { latest: new Date(Date.now() + 24 * 3600 * 1000) });
      const handed = proposalFileRead(proposalFileText(file));
      return handed;
    };
    const standing = async (chainId: string) =>
      (await client.roundsOnChain({ account: company, indexer: INDEXER, chainIds: [chainId] }))[chainId]!;

    beforeEach(async () => {
      chain = new ChainWithHistory(NET);
      results = [];
      founder = privateStateFor(1);
      const deploy = await accountDeployOf(founder);
      const seeded = chain.applyBlock(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy)
        )
      );
      if (seeded.type !== 'success') throw new Error(`the company account was not deployed: ${seeded.error}`);
      company = String(deploy.address).toLowerCase();
      chain.steps.push({
        kind: 'deploy',
        transaction: '00'.repeat(32),
        state: chain.contract(company).serialize(),
        block: { height: chain.height, at: Date.now() },
        succeeded: true
      });
      /* The first batch, which the founding seat's device checked; then a second, whose header nobody kept. */
      await anchorOnce('b1'.repeat(32));
      reached = { seq: 0, head: (await headNow()) as Hex, root: 'a0'.repeat(32) as Hex, dirVersion: 0 };
      await anchorOnce('b2'.repeat(32));
    });

    it('A RECOVERY CARRIED OUT FROM THE DEVICE LANDS IN THE FALLIBLE SECTION, AND THE CHAIN MOVES THE HEAD ON AND CLOSES ITS PROPOSAL', async () => {
      const doors = doorsWith({
        service: async (tx) => {
          sent(tx);
        }
      });
      const file = await raised(doors);
      /* RED WHEN: the raise does not count its raiser, or the raiser's own approve is sent again (the account refuses it). */
      expect(await standing(file.chainId)).toMatchObject({ held: 'open', approvals: 1 });
      const before = await headNow();
      const done = await carryOutRecoveryHere(doors, file);
      /* RED WHEN: a recovery is refused for landing in the fallible section - no recovery could ever be carried out. */
      expect(done.placement).toBe('fallible');
      /* RED WHEN: the recovery the chain took is not applied whole. */
      expect(results.at(-1)).toEqual({ circuits: ['recoverAnchor'], type: 'success', error: '' });
      /* RED WHEN: the head the device worked out is not the one the chain moved to, from the head it held. */
      expect(await headNow()).toBe(done.head);
      expect(done.head).not.toBe(before);
      expect(done.header).toMatchObject({ kind: 'recovery', seq: 1, resumesFrom: file.resumesFrom, changes: [] });
      /* RED WHEN: the recovery's proposal is left open once it is carried out. */
      expect(await standing(file.chainId)).toMatchObject({ held: 'closed', closedBy: ['recoverAnchor'] });
      /* RED WHEN: the history at the wallet's indexer is not read for the call that moved the head: a device could not say a recovery moved it. */
      expect((await onChain()).landed.at(-1)).toMatchObject({ head: done.head, anchorsInBlock: 1, recovered: true });
    });

    it('A CARRYING OUT ANOTHER ANCHOR BEATS LANDS AND WRITES NOTHING; THE DEVICE READS IT OFF THE TRANSACTION AND SAYS THE RECOVERY IS VOID, AND CARRIED OUT AGAIN IT IS REFUSED BEFORE ANYTHING IS SENT', async () => {
      let beatOnce = true;
      /* Between the device building the recovery and the chain taking it, another anchor lands. */
      const doors = doorsWith({
        service: async (tx) => {
          if (beatOnce && callsIn(read(tx)).includes('recoverAnchor')) {
            beatOnce = false;
            await anchorOnce('b3'.repeat(32));
          }
          sent(tx);
        }
      });
      const file = await raised(doors);
      const said = await carryOutRecoveryHere(doors, file).then(
        () => null,
        (e: unknown) => e
      );
      /* RED WHEN: the chain refuses the beaten recovery whole - then it would not be in the fallible section, and its fee not paid. */
      expect(results.at(-1)).toMatchObject({ circuits: ['recoverAnchor'], type: 'partialSuccess' });
      /* RED WHEN: a beaten carrying out is believed carried out, or said as anything but another anchor first and the recovery void. */
      expect(said).toBeInstanceOf(RecoveryNotCarriedOut);
      expect(said instanceof Error ? said.message : said).toMatch(
        /^another anchor of the company's records got there first, so this carrying out wrote nothing and its fee was paid\. The head the recovery was raised on has moved, so it is void: raise it again and have it approved$/u
      );
      /* RED WHEN: the beaten call wrote anything - the head is the other anchor's, and the proposal still open, its refused call in the history. */
      const after = await standing(file.chainId);
      expect(after).toMatchObject({ held: 'open', approvals: 1, failedCalls: ['recoverAnchor'] });
      const beaten = await headNow();
      const tried = results.length;
      /* RED WHEN: a recovery raised on a head the chain has moved past is built and sent again, to be refused after its fee. */
      await expect(carryOutRecoveryHere(doors, file)).rejects.toThrow(
        /anchored again after this recovery was raised.*Nothing was built or sent\. Raise the recovery again/su
      );
      expect(results).toHaveLength(tried);
      expect(await headNow()).toBe(beaten);
    });

    it("A RECOVERY SHORT OF THE APPROVALS THE ACCOUNT ASKS - ITS POLICY BAR ABOVE ITS THRESHOLD - IS REFUSED AS IT IS BUILT, IN THE ACCOUNT'S OWN WORDS, AND NOTHING IS KEPT OR SENT; A SECOND SIGNER'S APPROVAL THEN MEETS THE BAR AND IT IS CARRIED OUT", async () => {
      const doors = doorsWith({
        service: async (tx) => {
          sent(tx);
        }
      });
      /** One governance change raised from the founding seat's device (the raise is its approval), then carried out by `order`. */
      const governed = async (
        change: GovernanceOnTheWire,
        carry: (proposal: string, proposalSalt: string) => GovernedCallOrder
      ) => {
        const { file: f } = await raiseFromTheChain(doors, { change, summary: 'a change' });
        const identity = await client.proposalIdentity(change, f.salt);
        const { tx } = await client.governedCall({
          account: company,
          material: material(founder),
          chain: callState(),
          opened: {
            chainId: identity.chainId,
            digest: identity.digest,
            vault: identity.noVault,
            salt: f.salt,
            summary: f.summary,
            governance: change,
            half: { assetId: hex(assetIdBytes(NO_ASSET)), changeAmount: '0', changeBatchDigest: commit('', '') }
          },
          order: carry(identity.chainId, f.salt)
        });
        sent(tx);
        expect(results.at(-1)).toMatchObject({ type: 'success' });
      };
      /* A second signer invited and seated by their own wallet, then the company's policy bar raised to two, above its threshold of one. */
      const blake = privateStateFor(2);
      const invitation = {
        kind: 'add-signer',
        address: hex(invitedAddressCommitmentOf(invitedAddressFor(blake))),
        scope: hex(blake.scope)
      } as const;
      const { file: invited } = await raiseFromTheChain(doors, { change: invitation, summary: 'an invitation' });
      const invitedAs = await client.proposalIdentity(invitation, invited.salt);
      sent(
        await inviteeSeatCall({
          accountCompiled,
          accountZk,
          company,
          network: NET,
          accountState: chain.contract(company).serialize(),
          who: blake,
          proposal: invitedAs.chainId,
          salt: invited.salt
        })
      );
      expect(results.at(-1)).toMatchObject({ type: 'success' });
      await governed({ kind: 'policy-bar', bar: '2' }, (proposal, proposalSalt) => ({
        circuit: 'setPolicyBar',
        bar: '2',
        proposal,
        proposalSalt
      }));
      const file = await raised(doors);
      expect(await standing(file.chainId)).toMatchObject({ held: 'open', approvals: 1 });
      const kept = treeKeptInMemory();
      const sentBefore = results.length;
      /* RED WHEN: the device judges the approvals by its threshold and keeps a header for a call the account refuses. */
      await expect(carryOutRecoveryHere({ ...doors, headers: kept.headers }, file)).rejects.toThrow(
        /^the recovery of the company's records was not carried out: .*needs as many approvals as a policy change needs, and at least the threshold; ask more signers to approve it\. Nothing was built or sent\.$/u
      );
      expect(await kept.headers.at(COMPANY_ID, 1)).toEqual([]);
      expect(results).toHaveLength(sentBefore);
      expect(await standing(file.chainId)).toMatchObject({ held: 'open' });

      /* RED WHEN: a second signer's approval does not meet the bar, or the recovery is still refused at it. */
      await approveRecoveryHere({ ...doors, material: material(privateStateFor(2)) }, file);
      expect(await standing(file.chainId)).toMatchObject({ held: 'open', approvals: 2 });
      const done = await carryOutRecoveryHere({ ...doors, headers: kept.headers }, file);
      expect(results.at(-1)).toEqual({ circuits: ['recoverAnchor'], type: 'success', error: '' });
      expect(await standing(file.chainId)).toMatchObject({ held: 'closed', closedBy: ['recoverAnchor'] });
      expect(await headNow()).toBe(done.head);
    });
  }
);
