import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { ledger, pureCircuits } from 'vaults-contracts/account';
import { Chain } from 'vaults-contracts/test/a-chain-of-one-transaction-a-block';
import { keysOnDisk, provingKeysHere, walletKeysProblems } from 'vaults-contracts/test/keys-on-disk';
import { AccountSimulator, change, privateStateFor } from 'vaults-contracts/test/simulator';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { DEPLOYED_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { bytesOfCells, SEALING_KEY_BYTES, sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import { seatCallRefusal } from 'vaults-core/wiring/seat-call-checks.js';
import { answeredTo } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { answerVaultAsk, type WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { ProverThread } from './a-proving-thread-for-the-wallets-tests.test-support.js';
import { ACCOUNT_KEYS_FOLDER } from './key-material.js';
import { keptProvers } from './proving.js';
import { vaultBuilderDeps } from './vault-builder.js';

/* A signer invited by address takes the seat from their own wallet: the wallet builds and proves `seatInvited` with its own keys and the account takes it. */

const ROOT = join(import.meta.dirname, '..', '..', '..', '..');
const ACCOUNT_KEYS = join(ROOT, 'contracts', 'managed', 'keys');
const WALLET_KEYS = join(ROOT, 'apps', 'wallet', 'public', 'keys');
const NET = 'undeployed';

/** Whether this run has the compiled keys: false only in a run declared to have none. */
const KEYS_HERE = provingKeysHere();
if (!KEYS_HERE)
  console.log(
    `  NOT CHECKED HERE: the wallet did not take a seat invited by address with its own keys, because ${keysOnDisk().why}`
  );

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');

describe.skipIf(!KEYS_HERE)(
  'A SIGNER INVITED BY ADDRESS IS SEATED FROM THEIR OWN WALLET AGAINST THE COMPILED ACCOUNT [needs the compiled account keys in contracts/managed/keys and in the wallet: `npm run compact`, then `npm run vendor-keys:account`]',
  () => {
    /* In a run with keys, a wallet key missing or stale is a failure naming it, never a stand-down. */
    beforeAll(() => expect(walletKeysProblems(), 'the wallet serves keys this build did not compile').toEqual([]));
    const LABEL = drawCompanyLabel();
    const dee = identityFromSecret(new Uint8Array(32).fill(44));
    const A = privateStateFor(1);
    const B = privateStateFor(2);
    let chain: Chain;
    let company: string;
    const accountView = () => ledger(runtime.ContractState.deserialize(chain.contract(company).serialize()).data);
    const c = change(0n, 911);
    const scope = MidnightCommitments.allVaults().toLowerCase();
    const coinOf = (who: ReturnType<typeof identityFromSecret>) => {
      const keys = L.ZswapSecretKeys.fromSeed(who.moneyAt(0).zswap);
      const raw = keys.coinSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize();
      return {
        secret: toHex(raw.slice(raw.length - 32)),
        public: String(keys.coinPublicKey).toLowerCase()
      };
    };
    const addressSalt = '3c'.repeat(32);
    let proposal: string;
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
    const deps = vaultBuilderDeps({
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
    const seatOf = (n: number) => {
      const keys = seatKeysFor(dee, LABEL, n);
      const signingSecret = toHex(keys.signingSecret);
      const walletKey = { tag: 'schnorr' as const, value: String(committeeKeyFor(dee, LABEL).value).toLowerCase() };
      const blinding = seatBlinding(walletKey, toHex(keys.salt));
      return {
        signingSecret,
        blinding,
        scope,
        leaf: storedSignerLeaf({ signingSecret, blinding, scope }, MidnightCommitments).toLowerCase()
      };
    };
    const chainNow = () => ({
      accountState: b64(chain.contract(company).serialize()),
      parameters: b64(L.LedgerParameters.initialParameters().serialize())
    });
    const seatAsked = async (id: number, coinSecretKey: Hex, build: () => Promise<WorkerDeps> = deps) =>
      answeredTo(
        await answerVaultAsk(build, {
          id,
          network: NET,
          ask: 'seat-invited',
          account: company,
          proposal,
          intoVacatedSlot: false,
          newThreshold: '0',
          sealingKey: toHex(sealingKeyPairOf(seatKeysFor(dee, LABEL, 0).sealingSeed).publicKey),
          proposalSalt: toHex(c.salt),
          material: { signingSecret: seatOf(0).signingSecret, blinding: seatOf(0).blinding, scope },
          invite: { coinSecretKey, addressSalt },
          chain: chainNow()
        }),
        'seat-invited'
      );

    beforeAll(async () => {
      chain = new Chain(NET);
      /* The company's two signers raise the invitation of Dee's private address with every right, and approve it to the seat bar. */
      const sim = await AccountSimulator.liveAccount([A, B], 2n);
      const address = MidnightCommitments.inviteAddressOf(coinOf(dee).public, addressSalt);
      const payload = pureCircuits.signerInvitePayload(Buffer.from(address, 'hex'), Buffer.from(scope, 'hex'), 0n);
      await sim.as(sim.applying(A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      await sim.as(B).approve(id);
      proposal = toHex(id);
      /* The account, as the simulator left it, placed in a blank ledger with this build's verifier keys. */
      const held = new runtime.ContractState();
      held.data = sim.contractStateForCall.data;
      for (const circuit of DEPLOYED_CIRCUITS) {
        const op = new runtime.ContractOperation();
        op.verifierKey = new Uint8Array(readFileSync(join(ACCOUNT_KEYS, `${circuit}.verifier`)));
        held.setOperation(circuit, op);
      }
      const deploy = new L.ContractDeploy(L.ContractState.deserialize(held.serialize()));
      const placed = chain.apply(
        L.Transaction.fromParts(
          NET,
          undefined,
          undefined,
          L.Intent.new(new Date(Date.now() + 600_000)).addDeploy(deploy)
        ),
        false
      );
      if (!placed.ok) throw new Error(`the company account was not placed: ${placed.error}`);
      company = String(deploy.address).toLowerCase();
    }, 170_000);

    it('RED WHEN: a wallet holding another address builds the seat', async () => {
      await expect(seatAsked(1, coinOf(identityFromSecret(new Uint8Array(32).fill(45))).secret)).rejects.toThrow(
        /does not invite this wallet/u
      );
    }, 170_000);

    it("the seat is built in the wallet's own builder on the account's state, and the account seats it and closes the invitation", async () => {
      const unproven: unknown[] = [];
      const building = async (): Promise<WorkerDeps> => ({
        ...(await deps()),
        prove: async (u) => {
          unproven.push(u);
          return u;
        }
      });
      const answer = await seatAsked(3, coinOf(dee).secret, building);
      /* RED WHEN: the seat is built anywhere but in the wallet's own builder, which hands it to the wallet's prover. */
      expect(unproven).toHaveLength(1);
      const tx = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
        'signature',
        'pre-proof',
        'pre-binding',
        Buffer.from(answer.tx, 'base64')
      );
      /* RED WHEN: the fee route does not know a seat call by the open proposal it closes, or pays for one closing no open proposal. */
      expect(seatCallRefusal(tx, { address: company, openProposals: [proposal] })).toBeNull();
      expect(seatCallRefusal(tx, { address: company, openProposals: [] })).toMatch(/takes no seat/u);
      const before = chain.state;
      /* RED WHEN: the call the wallet builds is not the seat the account takes on its state as the chain holds it. */
      expect(chain.apply(tx, false)).toEqual({ ok: true, error: '' });
      const view = accountView();
      expect(view.signerLeaves.member(Buffer.from(seatOf(0).leaf, 'hex'))).toBe(true);
      expect(view.proposals.member(Buffer.from(proposal, 'hex'))).toBe(false);
      /* RED WHEN: the seat lands without its own sealing key, so a secret run waits for the person to come back. */
      expect(bytesOfCells(view.sealingKeys.lookup(Buffer.from(seatOf(0).leaf, 'hex')), SEALING_KEY_BYTES)).toEqual(
        sealingKeyPairOf(seatKeysFor(dee, LABEL, 0).sealingSeed).publicKey
      );
      chain.state = before;
    }, 170_000);

    it("the wallet proves its own seat with the address's coin key and its own pinned keys, and the account takes the proven call and seats it", async () => {
      const answer = await seatAsked(2, coinOf(dee).secret);
      const tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', Buffer.from(answer.tx, 'base64'));
      /* RED WHEN: the proven seat is not a call the account takes on its state, or the account refuses the seat. The proof
       * itself is not verified here: the ledger package this build ships verifies no contract proof; the node does. */
      expect(chain.apply(tx, true)).toEqual({ ok: true, error: '' });
      /* RED WHEN: the seat the account holds is not the wallet's own seat 0, or the invitation stays open. */
      const view = accountView();
      expect(view.signerLeaves.member(Buffer.from(seatOf(0).leaf, 'hex'))).toBe(true);
      expect(view.proposals.member(Buffer.from(proposal, 'hex'))).toBe(false);
      /* RED WHEN: the seat's proving key comes from anywhere but the wallet's own pinned folder. */
      expect(fetched.some((u) => u.endsWith(`${ACCOUNT_KEYS_FOLDER}/seatInvited.prover`))).toBe(true);
    }, 600_000);
  }
);
