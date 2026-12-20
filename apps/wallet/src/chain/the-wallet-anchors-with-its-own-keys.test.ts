import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as L from '@midnightntwrk/ledger-v9';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import * as accountModule from '../../../../contracts/managed/contract/index.js';
import { Chain } from '../../../../contracts/test/a-chain-of-one-transaction-a-block.js';
import { keysOnDisk, provingKeysHere, walletKeysProblems } from '../../../../contracts/test/keys-on-disk.js';
import { accountDeployOf, privateStateFor } from '../../../../contracts/test/simulator.js';
import { answerVaultAsk, type WorkerDeps } from '../../../../packages/web-shared/src/vault-worker-entry.js';
import { EMPTY_HEAD } from '../../../../src/midnight/record-manifest.js';
import { answeredTo } from '../../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { ProverThread } from './a-proving-thread-for-the-wallets-tests.test-support.js';
import { ACCOUNT_CIRCUITS_THE_WALLET_PROVES } from './account-circuits.js';
import { ACCOUNT_KEYS_FOLDER, makePinnedKeyMaterialProvider } from './key-material.js';
import { keptProvers } from './proving.js';
import { vaultBuilderDeps } from './vault-builder.js';

/* The wallet moves a company's record anchor with its own pinned keys, in its own vault builder and on its own proving worker. */

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const ACCOUNT_KEYS = join(ROOT, 'contracts', 'managed', 'keys');
const WALLET_KEYS = join(ROOT, 'apps', 'wallet', 'public', 'keys');
const NET = 'undeployed';

/** Whether this run has the compiled keys: false only in a run declared to have none. */
const KEYS_HERE = provingKeysHere();
if (!KEYS_HERE)
  console.log(
    `  NOT CHECKED HERE: the wallet did not anchor the company's records with its own keys, because ${keysOnDisk().why}`
  );

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');

describe.skipIf(!KEYS_HERE)(
  "THE WALLET ANCHORS THE COMPANY'S RECORDS WITH ITS OWN KEYS [needs the compiled account keys in contracts/managed/keys and in the wallet: `npm run compact`, then `npm run vendor-keys:account`, which runs vendor-keys --account]",
  () => {
    /* In a run with keys, a wallet key missing or stale is a failure naming it, never a stand-down. */
    beforeAll(() => expect(walletKeysProblems(), 'the wallet serves keys this build did not compile').toEqual([]));
    let chain: Chain;
    let company: string;
    const founder = privateStateFor(1);
    const material = {
      signingSecret: hex(founder.secretKey),
      blinding: hex(founder.blinding),
      scope: hex(founder.scope)
    };
    const fetched: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      fetched.push(url);
      const file = join(WALLET_KEYS, url.replace(/^\/keys\//u, ''));
      return existsSync(file)
        ? new Response(new Uint8Array(readFileSync(file)))
        : new Response('none', { status: 404 });
    };
    const store = new Map<string, Uint8Array>();
    const base = vaultBuilderDeps({
      keyMaterial: {
        fetchFn,
        cache: {
          get: async (p) => store.get(p)?.slice() ?? null,
          put: async (p, b) => {
            store.set(p, b.slice());
          },
          remove: async (p) => {
            store.delete(p);
          }
        }
      },
      provers: keptProvers(() => new ProverThread())
    });
    let reads = 0;
    /* The indexer the wallet reads through, serving the account as the chain holds it now as its one step of history. */
    const deps = async (): Promise<WorkerDeps> => ({
      ...(await base()),
      historyAt: () => {
        const read = ++reads;
        return {
          latest: async () => `${read}`.padStart(64, '0'),
          of: async () => [
            {
              kind: 'call',
              transaction: `${read}`.padStart(64, '0'),
              succeeded: true,
              state: chain.contract(company).serialize(),
              block: { height: read, at: read }
            }
          ]
        };
      }
    });

    beforeEach(async () => {
      chain = new Chain(NET);
      const deploy = await accountDeployOf(founder);
      const seeded = chain.apply(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy)
        ),
        false
      );
      if (!seeded.ok) throw new Error(`the company account was not deployed: ${seeded.error}`);
      company = String(deploy.address).toLowerCase();
    });

    const indexerOf = { indexerUri: 'https://indexer.wallet.example', indexerWsUri: 'wss://indexer.wallet.example' };
    const chainNow = () => ({
      blockHash: '00'.repeat(32),
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });

    it("the anchor is built in the wallet's vault builder on the account's state, and the key served to prove it is the anchor's own", async () => {
      const unproven: unknown[] = [];
      const building = async (): Promise<WorkerDeps> => ({
        ...(await deps()),
        prove: async (u) => {
          unproven.push(u);
          return u;
        }
      });
      const read = answeredTo(
        await answerVaultAsk(building, {
          id: 1,
          network: NET,
          ask: 'anchors-on-chain',
          account: company,
          indexer: indexerOf
        }),
        'anchors-on-chain'
      );
      const answer = answeredTo(
        await answerVaultAsk(building, {
          id: 2,
          network: NET,
          ask: 'anchor',
          account: company,
          material,
          previous: EMPTY_HEAD,
          batch: 'b1'.repeat(32),
          held: read.now,
          chain: chainNow()
        }),
        'anchor'
      );
      // RED WHEN: the anchor is built anywhere but in the wallet's own vault builder, which hands it to the wallet's prover
      expect(unproven).toHaveLength(1);
      const tx = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', Buffer.from(answer.tx, 'base64'));
      // RED WHEN: the call the wallet builds does not move the company's head on, on the account's state as the chain holds it
      expect(chain.apply(tx, false)).toEqual({ ok: true, error: '' });
      // RED WHEN: the proving key the wallet serves for the anchor is not the account's own, at the account's own location
      const vk = new Uint8Array(readFileSync(join(ACCOUNT_KEYS, 'anchor.verifier')));
      const keys = makePinnedKeyMaterialProvider({
        fetchFn,
        cache: {
          get: async () => null,
          put: async () => {
            /* nothing is kept */
          },
          remove: async () => {
            /* nothing is kept */
          }
        },
        accountCircuits: ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
        compiledVerifierKeys: accountModule.expectedVk
      });
      const served = await keys.lookupKey(`contract:${company}/anchor?vk=${sha(vk)}`);
      expect(sha(served!.proverKey)).toBe(sha(new Uint8Array(readFileSync(join(ACCOUNT_KEYS, 'anchor.prover')))));
    }, 170_000);

    it("the anchor is built and proved in the wallet's vault builder, and the chain checks its proof and moves the head on", async () => {
      const read = answeredTo(
        await answerVaultAsk(deps, {
          id: 1,
          network: NET,
          ask: 'anchors-on-chain',
          account: company,
          indexer: indexerOf
        }),
        'anchors-on-chain'
      );
      const answer = answeredTo(
        await answerVaultAsk(deps, {
          id: 2,
          network: NET,
          ask: 'anchor',
          account: company,
          material,
          previous: EMPTY_HEAD,
          batch: 'b1'.repeat(32),
          held: read.now,
          chain: chainNow()
        }),
        'anchor'
      );
      // RED WHEN: the wallet proves the anchor with a key other than the one the account was deployed with, or cannot prove it at all
      const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', Buffer.from(answer.tx, 'base64'));
      expect(chain.apply(tx, true)).toEqual({ ok: true, error: '' });
      // RED WHEN: the anchor's proving key comes from anywhere but the wallet's own pinned folder
      expect(fetched.some((u) => u.endsWith(`${ACCOUNT_KEYS_FOLDER}/anchor.prover`))).toBe(true);
      const after = answeredTo(
        await answerVaultAsk(deps, {
          id: 3,
          network: NET,
          ask: 'anchors-on-chain',
          account: company,
          indexer: indexerOf
        }),
        'anchors-on-chain'
      );
      // RED WHEN: the anchor lands without moving the company's head on from the empty one
      expect(after.landed.at(-1)?.head).not.toBe(EMPTY_HEAD);
      expect(after.landed).toHaveLength(1);
    }, 600_000);
  }
);
