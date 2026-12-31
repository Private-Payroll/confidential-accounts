import { randomBytes } from 'node:crypto';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as accountModule from 'vaults-contracts/account';
import { foundedAndSealed, seatLeaves } from 'vaults-contracts/test/a-founding-seat-that-sealed';
import {
  COMPANY_LABEL,
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  PAY_RECORD_KEY,
  privateStateFor
} from 'vaults-contracts/test/simulator';
import { witnesses } from 'vaults-contracts/witnesses';
import { COMPANY_ADDRESS_NOT_VALID, companyAddressRefusal } from 'vaults-web-shared/company-address-refused.js';
import { describe, expect, it, vi } from 'vitest';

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
  it('are every circuit a signer governs the account with, the two that anchor its records, the charge of a payment to its period, the seat an invited person takes and its seal', () => {
    // RED WHEN: a circuit a seat action needs is left out of what the wallet proves, so that action can only be proved on the page; or a vault under a spending policy cannot be paid from the wallet; or a person invited cannot take their seat from their own wallet; or the pay key cannot be changed from the wallet
    expect([...ACCOUNT_CIRCUITS_THE_WALLET_PROVES].sort()).toEqual([
      'adopt',
      'anchor',
      'approve',
      'cancel',
      'clearRun',
      'closeDeadProposal',
      'propose',
      'recoverAnchor',
      'removeSignerAndSetThreshold',
      'rotateCompanyKeys',
      'sealToSeat',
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
    const deps = vi.fn(accountBuilderDeps({ keysAt: 'http://wallet.test/keys' }));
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
    const real = await accountBuilderDeps({ keysAt: 'http://wallet.test/keys' })();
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

  it("reads where the founding seal stands from the account state it is handed: epoch 0's key, the seat's key and its wrap", async () => {
    const founder = privateStateFor(1);
    const init = await new accountModule.Contract(witnesses).initialState(
      runtime.createConstructorContext(founder, '0'.repeat(64)),
      leafOfDevice(founder),
      COMPANY_LABEL,
      FIRST_PAY_KEY_COMMITMENT
    );
    const standingFor = async (key: Uint8Array) => {
      const answer = await answerAccountAsk(accountBuilderDeps({ keysAt: 'http://wallet.test/keys' }), {
        id: 3,
        ask: 'founding-seal-standing',
        key: hex(key),
        leaf: hex(leafOfDevice(founder)),
        accountState: Buffer.from(init.currentContractState.serialize()).toString('base64')
      });
      if (!answer.ok || answer.ask !== 'founding-seal-standing')
        throw new Error(`no standing: ${JSON.stringify(answer)}`);
      return answer.standing;
    };
    // RED WHEN: the standing is read from another epoch than 0, or judged against another key than the one asked about
    expect(await standingFor(PAY_RECORD_KEY)).toEqual({
      committed: hex(FIRST_PAY_KEY_COMMITMENT),
      isThisKey: true,
      published: false,
      wrapped: false,
      sealed: false
    });
    expect((await standingFor(new Uint8Array(randomBytes(32)))).isThisKey).toBe(false);
  });

  it('reads the founding seal done once the founding seat, having sealed, has left the account', async () => {
    const [founder, b, c] = [privateStateFor(1), privateStateFor(2), privateStateFor(3)];
    const sim = await foundedAndSealed([founder, b, c]);
    await seatLeaves(sim, founder, [b, c]);
    const answer = await answerAccountAsk(accountBuilderDeps({ keysAt: 'http://wallet.test/keys' }), {
      id: 4,
      ask: 'founding-seal-standing',
      key: hex(PAY_RECORD_KEY),
      leaf: hex(sim.leafOf(founder)),
      accountState: Buffer.from(sim.contractStateForCall.serialize()).toString('base64')
    });
    if (!answer.ok || answer.ask !== 'founding-seal-standing')
      throw new Error(`no standing: ${JSON.stringify(answer)}`);
    // RED WHEN: the founding seat's removal, which drops its key and wrap, reads as a seal still owed
    expect(answer.standing).toMatchObject({ published: false, wrapped: false, sealed: true });
  });
});
