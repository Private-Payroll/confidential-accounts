import { randomBytes } from 'node:crypto';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { describe, expect, it, vi } from 'vitest';

import * as accountModule from '../../../../contracts/managed/contract/index.js';
import { witnesses } from '../../../../contracts/src/witnesses.js';
import { COMPANY_LABEL, leafOfDevice, privateStateFor } from '../../../../contracts/test/simulator.js';
import {
  COMPANY_ADDRESS_NOT_VALID,
  companyAddressRefusal
} from '../../../../packages/web-shared/src/company-address-refused.js';
import { newWrappingKeypair } from '../../../../src/core/crypto.js';
import { payKeyRoundOf } from '../../../../src/midnight/pay-key-round.js';
import {
  type AccountBuilderAsk,
  accountBuilderDeps,
  type AccountBuildingDeps,
  answerAccountAsk,
  startAccountBuilder
} from './account-builder.js';
import { ACCOUNT_CIRCUITS_THE_WALLET_PROVES } from './account-circuits.js';

/* The wallet's account builder, asked as its worker is asked: what it reads, refuses and says, with no keys needed.
 * What it proves with real keys is in `the-wallet-proves-the-pay-key.test.ts`. */

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

describe('the account circuits the wallet proves', () => {
  it('are every circuit a signer governs the account with, the two that anchor its records, the charge of a payment to its period, and the seat an invited person takes', () => {
    // RED WHEN: a circuit a seat action needs is left out of what the wallet proves, so that action can only be proved on the page; or a vault under a spending policy cannot be paid from the wallet; or a person invited cannot take their seat from their own wallet
    expect([...ACCOUNT_CIRCUITS_THE_WALLET_PROVES].sort()).toEqual([
      'adopt',
      'anchor',
      'approve',
      'cancel',
      'clearRun',
      'propose',
      'recoverAnchor',
      'removeSignerAndSetThreshold',
      'sealPayKey',
      'seatInvited',
      'setPolicy',
      'setPolicyBar',
      'setThreshold',
      'setVaultThreshold'
    ]);
  });
});

describe('the builder in its worker', () => {
  it('says it is ready only once it is listening, and answers each ask in the order it came', async () => {
    // RED WHEN: the builder says ready before it listens, so the first ask posted to it can be dropped
    const events: string[] = [];
    let listener: ((e: { data: unknown }) => void) | null = null;
    const answers: unknown[] = [];
    const scope = {
      addEventListener: (_t: 'message', l: (e: { data: unknown }) => void) => {
        events.push('listening');
        listener = l;
      },
      postMessage: (m: unknown) => {
        const kind = typeof m === 'object' && m !== null && 'kind' in m ? m.kind : undefined;
        events.push(typeof kind === 'string' ? kind : 'answer');
        if (kind === undefined) answers.push(m);
      }
    };
    const deps = vi.fn(accountBuilderDeps());
    startAccountBuilder(scope, deps);
    expect(events).toEqual(['listening', 'account-builder-ready']);
    listener!({ data: { id: 1, ask: 'deploy' } });
    listener!({ data: { id: 2, ask: 'deploy' } });
    listener!({ data: 'not an ask' });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toMatchObject([{ id: 1 }, { id: 2 }]);
    expect(answers[0]).toMatchObject({ ok: false, error: expect.stringMatching(/does not build/u) });
  });

  it('a call the builder refuses answers with its reason, and nothing is proved', async () => {
    // RED WHEN: a refused call escapes the builder instead of answering, so the starter waits for an answer that never comes
    const prove = vi.fn<AccountBuildingDeps['prove']>();
    const ask: AccountBuilderAsk = {
      id: 7,
      ask: 'governed-call',
      network: 'undeployed',
      account: 'not an account',
      order: { circuit: 'cancel', proposal: '00'.repeat(32) },
      material: { signingSecret: '01'.repeat(32), blinding: '02'.repeat(32), scope: '03'.repeat(32) },
      chain: { accountState: '', parameters: '' },
      opened: { chainId: '00'.repeat(32), digest: '', vault: '', salt: '', summary: '' }
    };
    const real = await accountBuilderDeps()();
    const answer = await answerAccountAsk(async () => ({ ...real, prove }), ask);
    expect(answer).toEqual({ id: 7, ok: false, error: COMPANY_ADDRESS_NOT_VALID, name: 'CompanyAddressNotValid' });
    expect(prove).not.toHaveBeenCalled();
  });

  it("says a runtime refusal in the signer's words only when it refuses the address the ask named", () => {
    // RED WHEN: any runtime refusal, or a refusal of an address that is a contract address, reads as the address refusal
    const refusal = new runtime.CompactError('Value nobody is not a contract address');
    expect(companyAddressRefusal('nobody', refusal)).toMatchObject({
      message: COMPANY_ADDRESS_NOT_VALID,
      cause: refusal
    });
    expect(companyAddressRefusal('c0'.repeat(32), new runtime.CompactError('failed assert: a check'))).toBeNull();
    expect(companyAddressRefusal('nobody', new Error('another failure'))).toBeNull();
    expect(companyAddressRefusal(undefined, refusal)).toBeNull();
  });

  it('reads where the pay-record key stands from the account state it is handed, and seals the key to the wrapping key named', async () => {
    // RED WHEN: the standing is worked out from another key than the pay-record key asked about, so the proposal it names is not the company's
    const founder = privateStateFor(1);
    const init = await new accountModule.Contract(witnesses).initialState(
      runtime.createConstructorContext(founder, '0'.repeat(64)),
      leafOfDevice(founder),
      COMPANY_LABEL
    );
    const key = hex(new Uint8Array(randomBytes(32)));
    const account = 'c0'.repeat(32);
    const answer = await answerAccountAsk(accountBuilderDeps(), {
      id: 3,
      ask: 'pay-key-standing',
      account,
      key,
      accountState: Buffer.from(init.currentContractState.serialize()).toString('base64'),
      signingSecret: hex(founder.secretKey),
      wrappingPublicKey: newWrappingKeypair().publicKey
    });
    if (!answer.ok || answer.ask !== 'pay-key-standing') throw new Error(`no standing: ${JSON.stringify(answer)}`);
    const round = payKeyRoundOf(accountModule.pureCircuits, key);
    expect(answer.standing.round).toMatchObject({
      proposal: round.proposal,
      commitment: round.commitment,
      salt: round.salt,
      open: false
    });
    expect(answer.standing.committed).toBeNull();
    expect(answer.standing.sealedMine).toBe(false);
    expect(answer.standing.noVault).toBe(hex(accountModule.pureCircuits.noVault()));
    expect(answer.standing.wrap).toHaveLength(4);
  });
});
