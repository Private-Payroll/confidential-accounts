/** The fee of a company's creation, over a creation built on a device and signed by its founding signer: only what was recorded is paid for. */
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { anAccountBornHeld } from 'vaults-contracts/test/an-account-born-held';
import { provingKeysHere } from 'vaults-contracts/test/keys-on-disk';
import { FIRST_PAY_KEY_COMMITMENT } from 'vaults-contracts/test/simulator';
import { toHex } from 'vaults-core/core/crypto.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { anAccountNotBornHeld, hex, LABEL, theVaultRoutes } from './company-vaults.test-support.js';
import { accountCreationExpectationsIn } from './vault-chain.js';

const w = theVaultRoutes();
const founder = identityFromWords(TEST_MNEMONIC);
const LEAF = hex(0x1c);

describe.skipIf(!provingKeysHere())(
  "A COMPANY'S CREATION IS PAID FOR ONLY AS IT WAS RECORDED [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    anAccountNotBornHeld(w);
    let made: Awaited<ReturnType<typeof anAccountBornHeld>>;
    beforeAll(async () => {
      made = await anAccountBornHeld({ network: 'undeployed', founder, label: LABEL, foundingLeaf: LEAF });
    }, 120_000);

    const recordedAt = async (address: string) => {
      const foundingKey = committeeKeyFor(founder, LABEL);
      await w.keep.at('acc_1').write(async (ops) => {
        await ops.recordAccountOpening({
          accountId: 'acc_1',
          foundingKey,
          foundingLeaf: LEAF,
          companyLabel: LABEL,
          payKeyCommitment: toHex(FIRST_PAY_KEY_COMMITMENT)
        });
        await ops.recordAccountDeploy({
          accountId: 'acc_1',
          address,
          foundingKey,
          deploy: '',
          inserts: [],
          recordedAt: ''
        });
      });
    };
    const fee = async (kind: string, proven: Uint8Array) => {
      w.finishedShape = (await readProvenTransaction(proven)).bind();
      return w.call('/api/accounts/acc_1/fee', 'ada', 'POST', { kind, tx: 'AAAA' });
    };
    /** The account as the chain holds it once its first step landed. */
    const deployed = () => {
      const [deploy] = [
        ...(L.Transaction.deserialize('signature', 'proof', 'pre-binding', made.deploy.proven).intents?.values() ?? [])
      ].flatMap((intent) => intent.actions);
      if (!(deploy instanceof L.ContractDeploy)) throw new Error('the creation deploys no contract');
      return runtime.ContractState.deserialize(deploy.initialState.serialize());
    };

    beforeEach(() => {
      /* As the service reads it before the account is on the chain: there is no company to answer. */
      w.acc1Seats = null;
      w.creation = accountCreationExpectationsIn(join(import.meta.dirname, '..', '..'));
    });

    it('the recorded deploy is paid for', { timeout: 120_000 }, async () => {
      await recordedAt(made.deploy.address);
      /* RED WHEN: a company's first transaction is refused its fee because the company is not on the chain yet. */
      expect(await fee('account-deploy', made.deploy.proven)).toMatchObject({ status: 200 });
    });

    it('a deploy for another address than the recorded one is refused', { timeout: 120_000 }, async () => {
      await recordedAt(hex(0x77));
      /* RED WHEN: the fee is paid for an account whose address nobody recorded, so a company is made and lost. */
      expect(await fee('account-deploy', made.deploy.proven)).toMatchObject({
        status: 422,
        body: { error: expect.stringMatching(/another account than the one recorded/u) }
      });
    });

    it('only the step the chain shows owed is paid for', { timeout: 120_000 }, async () => {
      await recordedAt(made.deploy.address);
      w.otherStates.set(made.deploy.address, deployed());
      const [first, second] = made.inserts;
      if (first === undefined || second === undefined) throw new Error('the creation has two later steps');
      /* RED WHEN: a later step is paid for before the one it follows is on the chain. */
      expect((await fee('creation-step', second.proven)).status).toBe(422);
      expect(await fee('creation-step', first.proven)).toMatchObject({ status: 200 });
    });

    it('no step is paid for of an account changed since its deploy', { timeout: 120_000 }, async () => {
      await recordedAt(made.deploy.address);
      const changed = deployed();
      const held = changed.maintenanceAuthority;
      changed.maintenanceAuthority = new runtime.ContractMaintenanceAuthority(held.committee, held.threshold, 5n);
      w.otherStates.set(made.deploy.address, changed);
      /* RED WHEN: the fee is paid for a step signed at a counter the account has passed, which no block takes. */
      expect(await fee('creation-step', made.inserts[0]!.proven)).toMatchObject({
        status: 422,
        body: { error: expect.stringMatching(/changed before its creation was finished/u) }
      });
    });
  }
);
