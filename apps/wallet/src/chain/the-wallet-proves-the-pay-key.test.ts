import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import * as accountModule from '../../../../contracts/managed/contract/index.js';
import { Chain } from '../../../../contracts/test/a-chain-of-one-transaction-a-block.js';
import { keysOnDisk, provingKeysHere, walletKeysProblems } from '../../../../contracts/test/keys-on-disk.js';
import {
  accountDeployOf,
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  PAY_RECORD_KEY,
  privateStateFor
} from '../../../../contracts/test/simulator.js';
import {
  buildGovernedCall,
  type GovernedCallOrder,
  type OpenedRound
} from '../../../../packages/web-shared/src/governed-call-builder.js';
import { answerVaultAsk, type WorkerDeps } from '../../../../packages/web-shared/src/vault-worker-entry.js';
import { NO_ASSET } from '../../../../src/core/assets.js';
import { sealingKeyPairOf, sealPayKeyTo } from '../../../../src/midnight/on-chain-seal.js';
import { answeredTo } from '../../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { ProverThread } from './a-proving-thread-for-the-wallets-tests.test-support.js';
import { accountBuilderDeps, answerAccountAsk } from './account-builder.js';
import { keptProvers } from './proving.js';
import { vaultBuilderDeps, type VaultBuilderOptions } from './vault-builder.js';

/* The wallet's account builder builds and proves the pay key's calls with its own keys, and the chain checks every proof. */

/* A raise's deadline as a device writes it down: a day after now, in seconds. */
const aDayFromNow = (): string => String(Math.floor(Date.now() / 1000) + 86_400);
const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const WALLET_KEYS = join(ROOT, 'apps', 'wallet', 'public', 'keys');
const NET = 'undeployed';

const CAN_PROVE_HERE = provingKeysHere();
if (!CAN_PROVE_HERE)
  console.log(
    `  NOT CHECKED HERE: the wallet did not prove the pay-record key's proposal, because ${keysOnDisk().why}`
  );

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');

describe.skipIf(!CAN_PROVE_HERE)(
  "THE WALLET PROVES THE PAY-RECORD KEY'S CALLS ITSELF [needs contracts/managed/keys and the account's keys and the network's parameters in the wallet: `npm run compact`, `npm run vendor-keys`, then `npm run vendor-keys:account`]",
  () => {
    /* In a run with keys, a key or parameter missing from the wallet is a failure naming it, never a stand-down. */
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
    const keyMaterial: VaultBuilderOptions['keyMaterial'] = {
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
    };
    const deps = accountBuilderDeps({ keyMaterial, provers: keptProvers(() => new ProverThread()) });
    /* The wallet's own vault builder, which builds the calls anyone may send, such as the close of a dead proposal. */
    const vaultDeps = vaultBuilderDeps({ keyMaterial, provers: keptProvers(() => new ProverThread()) });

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

    const callState = () => ({
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });

    /** A proposal to change the pay key, as the company's record opens it. */
    const thePayKeyRound = (raiseBy = aDayFromNow()) => {
      const P = accountModule.pureCircuits;
      const commitment = P.payKeyCommitmentOf(new Uint8Array(randomBytes(32)));
      const payload = P.payKeyPayload(commitment);
      const salt = new Uint8Array(randomBytes(32));
      const proposal = hex(P.proposalIdOf(payload, P.noVault(), salt));
      const payKey = { kind: 'pay-key', commitment: hex(commitment) } as const;
      const half = { assetId: NO_ASSET, changeAmount: '0', changeBatchDigest: '00'.repeat(32) };
      const opened: OpenedRound = {
        chainId: proposal,
        digest: hex(payload),
        vault: hex(P.noVault()),
        salt: hex(salt),
        summary: '',
        governance: payKey,
        half,
        raiseBy
      };
      const propose: GovernedCallOrder = {
        circuit: 'propose',
        payKey,
        half: { ...half, assetBlinding: hex(new Uint8Array(randomBytes(32))), proposalSalt: hex(salt) },
        proposal
      };
      return { proposal, opened, propose };
    };

    const proved = (tx: string) =>
      L.Transaction.deserialize('signature', 'proof', 'pre-binding', Buffer.from(tx, 'base64'));
    const openOnChain = (proposal: string): boolean =>
      accountModule
        .ledger(runtime.ContractState.deserialize(chain.contract(company).serialize()).data)
        .proposals.member(Buffer.from(proposal, 'hex'));

    it('the proposal to commit the pay-record key is built and proved in the wallet, and the chain checks its proof and opens it', async () => {
      // RED WHEN: the wallet's prover cannot prove the account's proposal, or proves it against a key the account was not deployed with
      const round = thePayKeyRound();
      const answer = await answerAccountAsk(deps, {
        id: 2,
        ask: 'governed-call',
        network: NET,
        account: company,
        order: round.propose,
        material,
        chain: callState(),
        opened: round.opened
      });
      if (!answer.ok || answer.ask !== 'governed-call')
        throw new Error(`the proposal was not built: ${JSON.stringify(answer)}`);
      expect(chain.apply(proved(answer.tx), true)).toEqual({ ok: true, error: '' });
      expect(openOnChain(round.proposal)).toBe(true);
      expect(fetched.length).toBeGreaterThan(0);
      expect(fetched.filter((u) => !u.startsWith('/keys/'))).toEqual([]);
    }, 600_000);

    it('the proposal is withdrawn by a call built and proved in the wallet, and the chain checks its proof and closes it', async () => {
      // RED WHEN: a withdrawal proved in the wallet is not the call the account takes, so a seat cannot withdraw its own proposal from the wallet
      const round = thePayKeyRound();
      const unproved = await buildGovernedCall(
        { ...(await deps()), network: NET, prove: async (u) => u },
        {
          account: company,
          order: round.propose,
          material,
          opened: round.opened,
          chain: {
            accountState: chain.contract(company).serialize(),
            parameters: L.LedgerParameters.initialParameters().serialize()
          }
        }
      );
      expect(
        chain.apply(L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', unproved.proven), false)
      ).toEqual({ ok: true, error: '' });
      expect(openOnChain(round.proposal)).toBe(true);
      const answer = await answerAccountAsk(deps, {
        id: 3,
        ask: 'governed-call',
        network: NET,
        account: company,
        order: { circuit: 'cancel', proposal: round.proposal },
        material,
        chain: callState(),
        opened: round.opened
      });
      if (!answer.ok || answer.ask !== 'governed-call')
        throw new Error(`the withdrawal was not built: ${JSON.stringify(answer)}`);
      expect(chain.apply(proved(answer.tx), true)).toEqual({ ok: true, error: '' });
      expect(openOnChain(round.proposal)).toBe(false);
      expect(fetched.filter((u) => !u.startsWith('/keys/'))).toEqual([]);
    }, 600_000);

    it("a proposal past its time is closed by a call built and proved in the wallet's own vault builder, and the chain takes it", async () => {
      // RED WHEN: the wallet holds no key for closeDeadProposal, so a run past its time can never be closed from it
      const round = thePayKeyRound(String(Math.floor(Date.now() / 1000) + 8));
      const unproved = await buildGovernedCall(
        { ...(await deps()), network: NET, prove: async (u) => u },
        {
          account: company,
          order: round.propose,
          material,
          opened: round.opened,
          chain: {
            accountState: chain.contract(company).serialize(),
            parameters: L.LedgerParameters.initialParameters().serialize()
          }
        }
      );
      expect(
        chain.apply(L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', unproved.proven), false)
      ).toEqual({ ok: true, error: '' });
      await new Promise((past) => setTimeout(past, 10_000));
      /* The device judges the deadline past by its own clock with a margin, so its clock is put an hour on. */
      const closing = async (): Promise<WorkerDeps> => ({ ...(await vaultDeps()), now: () => Date.now() + 3_600_000 });
      const answer = answeredTo(
        await answerVaultAsk(closing, {
          id: 4,
          network: NET,
          ask: 'expired-close',
          account: company,
          proposal: round.proposal,
          chain: callState()
        }),
        'expired-close'
      );
      expect(chain.apply(proved(answer.tx), true)).toEqual({ ok: true, error: '' });
      expect(openOnChain(round.proposal)).toBe(false);
    }, 600_000);

    it("the founding seal, the founding seat's sealing key with epoch 0's key sealed to itself, is proved in the wallet from the chain as it stands, and the chain takes it", async () => {
      // RED WHEN: the founding seal is not built and proved in the wallet from the account as the chain holds it, or the chain does not take it
      const own = sealingKeyPairOf(new Uint8Array(randomBytes(32)));
      const leaf = hex(leafOfDevice(founder));
      const key = hex(PAY_RECORD_KEY);
      const standing = async (id: number) => {
        const a = await answerAccountAsk(deps, {
          id,
          ask: 'founding-seal-standing',
          accountState: callState().accountState,
          key,
          leaf
        });
        if (!a.ok || a.ask !== 'founding-seal-standing') throw new Error(`no standing: ${JSON.stringify(a)}`);
        return a.standing;
      };
      expect(await standing(10)).toEqual({
        committed: hex(FIRST_PAY_KEY_COMMITMENT),
        isThisKey: true,
        published: false,
        sealed: false,
        wrapped: false
      });
      const sealed = hex(sealPayKeyTo({ account: company, seat: leaf, key, sealingKey: own.publicKey }));
      const a = await answerAccountAsk(deps, {
        id: 11,
        ask: 'seal-to-seat',
        network: NET,
        account: company,
        material,
        chain: callState(),
        sealingKey: hex(own.publicKey),
        wrap: { recipient: leaf, sealed, payKey: key }
      });
      if (!a.ok || a.ask !== 'seal-to-seat') throw new Error(`the seal was not built: ${JSON.stringify(a)}`);
      expect(chain.apply(proved(a.tx), true)).toEqual({ ok: true, error: '' });
      expect(await standing(12)).toMatchObject({ published: true, wrapped: true });
      expect(fetched.filter((u) => !u.startsWith('/keys/'))).toEqual([]);
    }, 1_200_000);
  }
);
