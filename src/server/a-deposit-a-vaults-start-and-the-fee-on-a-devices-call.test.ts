/** A vault's deposit and start routes, and the fee a device's call is paid with, over the routes with the chain and the fee payer stood in. */
import { beforeEach, describe, expect, it } from 'vitest';

import { ANOTHER_REQUEST_HOLDS_IT } from '../core/another-request-holds-it.js';
import { NothingWasSent } from '../core/jobs.js';
import { FeeNotPaid, NetworkRefused, WalletFeeSponsor } from '../midnight/sponsor.js';
import { theMembersScope } from '../testing/scopes-through-their-checks.js';
import {
  aLaneThrough,
  anAccountNotBornHeld,
  aRefusedSpendProofThatCannotBePaidAgain,
  aWalletTheFeePayerDrives,
  hex,
  key,
  theVaultRoutes,
  VAULT
} from './company-vaults.test-support.js';

const w = theVaultRoutes();

describe('WHO HOLDS A CONTRACT IS NOT ASKED BEFORE MONEY GOES IN; HOW IT WAS CREATED IS', () => {
  const to = { committee: [key(1), key(2)], threshold: 2 };
  it('A CONTRACT BORN HELD IS FUNDED AT ANY COUNTER, AND ONE THE RECORD DOES NOT HOLD AS BORN HELD AT NONE', async () => {
    const rows = async () => (await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0];
    /* Changed twice since its deploy, every change signed by the committee then holding it: no history is read. */
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: to,
      bornHeld: true
    });
    w.authority = { ...to, counter: 2n };
    /* RED WHEN: a born-held vault changed more than once is refused for want of a history. */
    expect(await rows()).toMatchObject({ state: 'held-by-committee', why: null });
    w.authority = { ...to, counter: 0n };
    expect(await rows()).toMatchObject({ state: 'held-by-committee', why: null });
    /* The same chain, and a record written without the born-held reader: refused at every counter. */
    await w.keep.companyVault({ accountId: 'acc_1', vault: VAULT, deployedAt: '', deployRef: 'r', intended: to });
    for (const counter of [0n, 1n, 2n]) {
      w.authority = { ...to, counter };
      /* RED WHEN: counter 1 is funded with no record of how the vault was created. */
      expect((await rows()).why, String(counter)).toMatch(/were not read by this service at their creation/);
    }
    /* A second company's deploy at this address, or a second deploy for this company, is never recorded over the first. */
    expect(
      await w.keep.at('acc_2').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_2',
          address: hex(0xc0),
          foundingKey: key(1),
          deploy: '',
          insert: '',
          recordedAt: ''
        })
      )
    ).toBe(false);
    expect(
      await w.keep.at('acc_1').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_1',
          address: hex(0xc9),
          foundingKey: key(1),
          deploy: '',
          insert: '',
          recordedAt: ''
        })
      )
    ).toBe(false);
    /* And the account: with no record of it created from its founding signer's browser, every vault is refused. */
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: to,
      bornHeld: true
    });
    w.authority = { ...to, counter: 1n };
    expect(await rows()).toMatchObject({ state: 'held-by-committee', why: null });
  });

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it('A CONTRACT BORN HELD IS NOT FUNDED ON IT, NOR ON A RECORD OF SOME OTHER ADDRESS', async () => {
      const rows = async () => (await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows[0];
      await w.keep.companyVault({
        accountId: 'acc_1',
        vault: VAULT,
        deployedAt: '',
        deployRef: 'r',
        intended: to,
        bornHeld: true
      });
      w.authority = { ...to, counter: 1n };
      /* RED WHEN: an account created under any other key is funded because the chain shows the committee now. */
      expect((await rows()).why).toMatch(
        /the rules of this company's account, which every vault pays out on, were not read by this service at their creation/
      );
      /* RED WHEN: a record of some other address stands for the account the chain names. */
      await w.keep.at('acc_1').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_1',
          address: hex(0xc9),
          foundingKey: key(1),
          deploy: '',
          insert: '',
          recordedAt: ''
        })
      );
      expect((await rows()).why).toMatch(
        /which every vault pays out on, were not read by this service at their creation/
      );
    });
  });
});

describe("A PUBLIC DEPOSIT'S ROUTE", () => {
  const TOKEN = 'cd'.repeat(32);
  const vaultHeld = async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
  };
  const publicDeposit = (body: Record<string, unknown> = { tx: 'AAAA' }) =>
    w.call(`/api/accounts/acc_1/vaults/${VAULT}/public-deposit`, 'ada', 'POST', body);

  it('A PUBLIC DEPOSIT INTO A VAULT NOT STARTED IS REFUSED BEFORE THE GATE PAYS ANY FEE', async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    /* RED WHEN: the route stops asking the gate before it pays a fee. */
    w.startedNow = false;
    const notStarted = await publicDeposit();
    expect(notStarted).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(notStarted.body.error).toMatch(/has not yet adopted it/);
    expect(w.sent).toEqual([]);
  });

  describe('ON AN ACCOUNT THE RECORD DOES NOT HOLD AS BORN HELD', () => {
    anAccountNotBornHeld(w);
    it('IS SENT ONLY THROUGH THE ONE GATE ONCE THE ACCOUNT IS RECORDED BORN HELD, WHOEVER HOLDS THE VAULT, AND READ AS A PUBLIC DEPOSIT FROM THE TRANSACTION ALONE', async () => {
      const checks: ((tx: unknown) => unknown)[] = [];
      w.sendVault = async (_a, what, _arrival, _bytes, check) => {
        w.sent.push(what);
        checks.push(check);
        return { ref: 'r', at: 'now', transactionHash: 'h' };
      };
      await w.keep.companyVault({
        accountId: 'acc_1',
        vault: VAULT,
        deployedAt: '',
        deployRef: 'r',
        intended: { committee: [key(1), key(2)], threshold: 2 },
        bornHeld: true
      });
      /* RED WHEN: the route stops asking about the company's account too. */
      w.startedNow = true;
      expect(await publicDeposit()).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(w.sent).toEqual([]);
      await w.keep.at('acc_1').write((ops) =>
        ops.recordAccountDeploy({
          accountId: 'acc_1',
          address: hex(0xc0),
          foundingKey: key(1),
          deploy: 'ZA==',
          insert: 'aQ==',
          recordedAt: 'then'
        })
      );
      /* Held by keys the account does not have: a payment goes ahead all the same. */
      expect(await publicDeposit()).toMatchObject({ status: 200, body: { txRef: 'r', transactionHash: 'h' } });
      expect(w.sent).toEqual(['a public deposit into a vault']);
      /* RED WHEN: the route takes a public deposit only when the page names its token and amount, or sends with any reader but the public deposit's. */
      expect(await checks[0]!({})).toMatch(/^this is not this company's public deposit into this vault/);
    });
  });

  it('A BODY THAT CARRIES ANYTHING BUT THE TRANSACTION, THE TOKEN AND THE AMOUNT INCLUDED, IS REFUSED BEFORE ANYTHING IS READ', async () => {
    await vaultHeld();
    for (const [why, body] of [
      ['the token and the amount as well', { tx: 'AAAA', token: TOKEN, amount: '900' }],
      ['the token as well', { tx: 'AAAA', token: TOKEN }],
      ['something else as well', { tx: 'AAAA', vault: 'ee'.repeat(32) }],
      ['an empty transaction', { tx: '' }],
      ['no transaction', {}]
    ] as const) {
      /* RED WHEN: a page that still names the token and the amount is taken, so the service is told them beside the transaction. */
      expect(await publicDeposit(body), why).toMatchObject({ status: 400, body: { nothingWasSent: true } });
    }
    expect(w.sent).toEqual([]);
  });

  it("A VAULT THIS COMPANY DID NOT CREATE IS NOT THIS COMPANY'S", async () => {
    await w.keep.companyVault({
      accountId: 'acc_2',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 1 },
      bornHeld: true
    });
    expect((await publicDeposit()).status).toBe(404);
    expect(w.sent).toEqual([]);
  });
});

describe("A VAULT'S START", () => {
  /* One call, as the ledger names its parts, to `address`'s `circuit`. */
  const oneCall = (address: string, ...circuits: string[]) => ({
    intents: new Map([[1, { actions: circuits.map((c) => ({ address, entryPoint: new TextEncoder().encode(c) })) }]])
  });
  const START = Buffer.from([0xcc]).toString('base64');
  const at = (route: string) => `/api/accounts/acc_1/vaults/${VAULT}/start/${route}`;
  const checked = () => {
    w.sendVault = async (_a, what, _arr, bytes, check, read) => {
      const refusal = await check(await read(bytes));
      if (refusal !== null) throw new NothingWasSent(refusal);
      w.sent.push(what);
      return { ref: 'r', at: 'now', transactionHash: null };
    };
  };
  const heldVault = async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 2 },
      bornHeld: true
    });
    w.startedNow = false;
    checked();
  };

  it("IS SENT ONLY FOR A VAULT THAT IS THIS COMPANY'S AS THE CHAIN AND THE RECORD SHOW IT NOW, WHOEVER HOLDS IT", async () => {
    await heldVault();
    w.startShape = oneCall(hex(0xc0), 'adopt');
    w.pinnedNow = hex(0xc1);
    const r = await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' });
    /* RED WHEN: a step of a start is paid for on a vault pinned to another account. */
    expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(w.sent).toEqual([]);
    /* RED WHEN: a step of a start, which is the signers' own, waits on who holds the vault. */
    w.pinnedNow = hex(0xc0);
    w.authority = { committee: [key(9)], threshold: 1, counter: 0n };
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).status).toBe(
      200
    );
  });

  it('SENDS EACH STEP ONCE: A SECOND COPY WHILE THE FIRST MAY STILL LAND IS REFUSED, AN APPROVAL ONCE PER PERSON', async () => {
    await heldVault();
    w.startShape = oneCall(hex(0xc0), 'adopt');
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).status).toBe(
      200
    );
    /* RED WHEN: the same step is sent twice, and the second fee is paid for a refusal. */
    expect(await w.call(at('account'), 'bo', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).toMatchObject({
      status: 409,
      body: { nothingWasSent: true }
    });
    w.startShape = oneCall(hex(0xc0), 'approve');
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'approve' })).status).toBe(
      200
    );
    /* Another signer's approval of the same round is theirs to send. */
    expect((await w.call(at('account'), 'bo', 'POST', { tx: START, step: 'adoption', call: 'approve' })).status).toBe(
      200
    );
    expect(await w.call(at('account'), 'bo', 'POST', { tx: START, step: 'adoption', call: 'approve' })).toMatchObject({
      status: 409,
      body: { nothingWasSent: true }
    });
    expect(w.sent).toEqual([
      'adopting this vault',
      'approving the adoption of this vault',
      'approving the adoption of this vault'
    ]);
  });

  it('REFUSES A TRANSACTION THAT IS NOT WHAT THE ROUTE SAYS, AND A REFUSAL FREES THE STEP FOR ANOTHER TRY', async () => {
    await heldVault();
    /* RED WHEN: the route pays for another circuit, or a call on another account, than the step it was sent as. */
    w.startShape = oneCall(hex(0xc0), 'adopt');
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'approve' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    w.startShape = oneCall(hex(0xc1), 'approve');
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'approve' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    w.startShape = oneCall(hex(0xc0), 'approve');
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'approve' })).status).toBe(
      200
    );
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'secret-run', call: 'adopt' })).status).toBe(
      400
    );
    /* RED WHEN: a start's proposal is raised here, with no record of it written down; it is raised with its record instead. */
    w.startShape = oneCall(hex(0xc0), 'propose');
    for (const step of ['adoption', 'secret-run']) {
      expect(await w.call(at('account'), 'bo', 'POST', { tx: START, step, call: 'propose' })).toMatchObject({
        status: 400,
        body: { nothingWasSent: true }
      });
    }
    expect(w.sent).toEqual(['approving the adoption of this vault']);
  });

  it('SETS A FIRST SECRET ONLY WHILE THE VAULT HOLDS NONE, AND WRITES A COPY ONLY WHILE ONE IS STILL OWED', async () => {
    await heldVault();
    const started: { intents: Map<number, { actions: unknown[] }> } = oneCall(hex(0xc0), 'approveVaultChange');
    w.startShape = started;
    started.intents.get(1)!.actions.push({ address: VAULT, entryPoint: 'setNonceSecret' });
    w.secretNow = '5e'.repeat(32);
    /* RED WHEN: a first secret is sent for a vault that holds one already. */
    expect((await w.call(at('secret'), 'ada', 'POST', { tx: START })).body.error).toMatch(/already holds a secret/);
    w.secretNow = '00'.repeat(32);
    expect((await w.call(at('secret'), 'ada', 'POST', { tx: START })).status).toBe(200);
    w.startShape = oneCall(VAULT, 'writeSecretCopy');
    expect((await w.call(at('copy'), 'ada', 'POST', { tx: START, place: 0 })).status).toBe(200);
    expect((await w.call(at('copy'), 'ada', 'POST', { tx: START, place: 0 })).status).toBe(409);
    expect((await w.call(at('copy'), 'ada', 'POST', { tx: START, place: 1 })).status).toBe(200);
    w.startedNow = true;
    /* RED WHEN: a copy is paid for once every copy is written. */
    expect((await w.call(at('copy'), 'ada', 'POST', { tx: START, place: 2 })).body.error).toMatch(/already written/);
    expect(w.sent).toEqual([
      "setting this vault's first secret",
      "writing a sealed copy of this vault's secret",
      "writing a sealed copy of this vault's secret"
    ]);
  });

  /* RED WHEN: a step the node refused at its door stays held; a step of unknown outcome is freed (a second copy paid for);
   * or a fee not paid reaches the page without its code, or a step that may have landed carries one. */
  it('A STEP THE NODE REFUSED AT ITS DOOR IS FREED AT ONCE, WITH ITS CODE; ONE THAT MAY HAVE LANDED STAYS HELD', async () => {
    await heldVault();
    w.startShape = oneCall(hex(0xc0), 'adopt');
    w.sendVault = async () => {
      throw new NetworkRefused('refused at the door. Nothing was sent.');
    };
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true, code: 'network-refused' }
    });
    w.sendVault = async () => {
      throw new FeeNotPaid('the fee payer did not pay this fee. Nothing was sent.');
    };
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true, code: 'fee-not-paid' }
    });
    w.sendVault = async () => {
      throw Object.assign(new Error('the node did not answer'), { code: 'network-refused' });
    };
    const unknown = await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' });
    expect(unknown).toMatchObject({ status: 502, body: { nothingWasSent: false } });
    expect(unknown.body.code).toBeUndefined();
    checked();
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).toMatchObject({
      status: 409,
      body: { nothingWasSent: true, error: expect.stringMatching(/has not shown it yet/) }
    });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a step whose fee could not be paid again after a refused spend proof is held as one that may have landed. */
  it('A STEP WHOSE FEE COULD NOT BE PAID AGAIN AFTER A REFUSED SPEND PROOF IS FREED AT ONCE', async () => {
    await heldVault();
    w.startShape = oneCall(hex(0xc0), 'adopt');
    w.sendVault = aRefusedSpendProofThatCannotBePaidAgain();
    expect(await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true, code: 'fee-not-paid' }
    });
    checked();
    expect((await w.call(at('account'), 'ada', 'POST', { tx: START, step: 'adoption', call: 'adopt' })).status).toBe(
      200
    );
  });

  /* RED WHEN: a deploy kept on an older record is served back, though nothing reads it. */
  it('THE CHAIN VIEW OF A VAULT DOES NOT SERVE ITS DEPLOY', async () => {
    await heldVault();
    await w.keep.companyVault({ ...(await w.keep.at('acc_1').read((r) => r.getCompanyVault(VAULT)))!, deploy: 'AAAA' });
    expect((await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada')).body).not.toHaveProperty('deployed');
  });

  it('A VAULT HELD BY THE COMMITTEE AND NOT STARTED IS SAID AS ITS START OWED, AND TAKES NO DEPOSIT', async () => {
    await heldVault();
    const view = await w.call(`/api/accounts/acc_1/vaults/${VAULT}/chain`, 'ada');
    /* RED WHEN: a vault not started is read as not held, so its handover would be sent again. */
    expect(view.body).toMatchObject({ started: false });
    expect(view.body).not.toHaveProperty('fundable');
    expect((await w.call('/api/accounts/acc_1/vaults', 'ada')).body.rows).toEqual([
      expect.objectContaining({ vault: VAULT, state: 'start-owed' })
    ]);
    expect(await w.call(`/api/accounts/acc_1/vaults/${VAULT}/deposit`, 'ada', 'POST', { tx: 'AAAA' })).toMatchObject({
      status: 409,
      body: { nothingWasSent: true }
    });
  });
});

describe("ONLY THE FEE, ADDED TO A DEVICE'S CALL AND HANDED BACK", () => {
  /* One call to `circuit` on `address`, moving nothing, as the reader hands it to the route. */
  const oneCall = (address: string, circuit: string, more: unknown[] = []) => ({
    intents: new Map([
      [
        1,
        {
          actions: [{ address, entryPoint: circuit }, ...more],
          guaranteedUnshieldedOffer: undefined,
          fallibleUnshieldedOffer: undefined,
          dustActions: undefined
        }
      ]
    ])
  });
  const CALL = Buffer.from([0xee]).toString('base64');

  /* RED WHEN: the route stops handing the paid call back, or submits it. */
  it("a call to the company's own account gets only its fee, and comes back finished, unsent", async () => {
    w.accountCallShape = oneCall(hex(0xc0), 'approve');
    const r = await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
      tx: CALL,
      kind: 'account-call',
      contract: hex(0xc0),
      circuit: 'approve'
    });
    expect(r).toEqual({
      status: 200,
      body: { tx: Buffer.from([7, 7]).toString('base64'), transactionHash: 'h7', booking: expect.any(String) }
    });
    expect(w.sent).toEqual(['fee for a call whose fee alone is paid here']);
  });

  /* RED WHEN: the fee is paid for a call to a contract that is not the company's. */
  it('a call to any other contract is refused before any fee', async () => {
    w.accountCallShape = oneCall(hex(0xc1), 'approve');
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc1),
        circuit: 'approve'
      })
    ).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc0),
        circuit: 'approve'
      })
    ).toMatchObject({
      status: 422,
      body: { nothingWasSent: true, error: expect.stringMatching(/not this company's/u) }
    });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: the fee is paid for a transaction that does more than the one call it was asked for. */
  it('a call that is not the one call it names, or carries a second, is refused before any fee', async () => {
    w.accountCallShape = oneCall(hex(0xc0), 'propose');
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc0),
        circuit: 'approve'
      })
    ).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    w.accountCallShape = oneCall(hex(0xc0), 'approve', [{ address: hex(0xc0), entryPoint: 'propose' }]);
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc0),
        circuit: 'approve'
      })
    ).toMatchObject({ status: 422, body: { nothingWasSent: true } });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: the fee is paid for a vault call to a vault that is not this company's. */
  it('a vault call to a vault the company does not have is refused before any fee', async () => {
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'payout',
        contract: hex(0x99),
        circuit: 'payout'
      })
    ).toMatchObject({ status: 404, body: { nothingWasSent: true } });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a payment out of this company's funded vault is stopped at the funding gate, read as some other company's. */
  it("a payment out of the company's funded vault passes the funding gate and is held to its call's own check", async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1), key(2)], threshold: 2 },
      bornHeld: true
    });
    const paid = await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
      tx: '3Q==',
      kind: 'payout',
      contract: VAULT,
      circuit: 'payout'
    });
    expect(paid).toMatchObject({ status: 422, body: { nothingWasSent: true, callRefused: true } });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a request carrying more than the call and what it is, or one from someone not of the company, is paid for. */
  it('pays for nothing a member of the company did not ask, and nothing beyond the call', async () => {
    w.accountCallShape = oneCall(hex(0xc0), 'approve');
    expect(
      (
        await w.call('/api/accounts/acc_1/fee', 'carol', 'POST', {
          tx: CALL,
          kind: 'account-call',
          contract: hex(0xc0),
          circuit: 'approve'
        })
      ).status
    ).toBe(404);
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc0),
        circuit: 'approve',
        pays: '1'
      })
    ).toMatchObject({ status: 400, body: { nothingWasSent: true } });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a deployment that pays no fees answers as though it might have. */
  it('a deployment that pays no fees says so, with nothing sent', async () => {
    w.feeAddedTo = undefined;
    w.accountCallShape = oneCall(hex(0xc0), 'approve');
    expect(
      await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
        tx: CALL,
        kind: 'account-call',
        contract: hex(0xc0),
        circuit: 'approve'
      })
    ).toMatchObject({ status: 503, body: { nothingWasSent: true } });
  });
});

describe("A CALL HANDED BACK WITH ITS FEE HOLDS ITS COMPANY'S AND ITS MEMBER'S TURN, AND NOBODY ELSE'S", () => {
  const CALL = Buffer.from([0xee]).toString('base64');
  const approve = { tx: CALL, kind: 'account-call', contract: hex(0xc0), circuit: 'approve' };
  beforeEach(() => {
    w.accountCallShape = {
      intents: new Map([
        [
          1,
          {
            actions: [{ address: hex(0xc0), entryPoint: 'approve' }],
            guaranteedUnshieldedOffer: undefined,
            fallibleUnshieldedOffer: undefined,
            dustActions: undefined
          }
        ]
      ])
    };
  });

  /* RED WHEN: a company or a member holds more than one handed-back call at once, or saying done does not free the turn. */
  it('one at a time per company and per member, freed when the member who was handed it says done, and nothing released', async () => {
    const done: string[] = [];
    w.feeAddedTo = async () => ({
      tx: new Uint8Array([7]),
      transactionHash: 'h',
      done: async () => {
        done.push('done');
      }
    });
    const first = await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', approve);
    expect(first.status).toBe(200);
    /* RED WHEN: a second call for the same company is booked while the first is still held, stalling the fee payer. */
    expect(await w.call('/api/accounts/acc_1/fee', 'bo', 'POST', approve)).toMatchObject({
      status: 409,
      body: { nothingWasSent: true, ...ANOTHER_REQUEST_HOLDS_IT }
    });
    /* RED WHEN: another company's call is held up by this one's held fee. */
    expect((await w.call('/api/accounts/acc_2/fee', 'carol', 'POST', { ...approve, contract: hex(0xc1) })).status).toBe(
      200
    );
    /* RED WHEN: anyone but the member who was handed it can free its turn. */
    expect((await w.call('/api/accounts/acc_1/fee/done', 'bo', 'POST', { booking: first.body.booking })).body).toEqual({
      done: false
    });
    expect((await w.call('/api/accounts/acc_1/fee/done', 'ada', 'POST', { booking: first.body.booking })).body).toEqual(
      {
        done: true
      }
    );
    expect(done).toEqual(['done']);
    expect((await w.call('/api/accounts/acc_1/fee', 'bo', 'POST', approve)).status).toBe(200);
  });

  /* RED WHEN: the company's turn is held in one process only, so a second process books a second call beside it. */
  it("a second process of the same service holds the company's turn too, until the member says done", async () => {
    const first = await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', approve);
    expect(first.status).toBe(200);
    expect(await w.callASecondProcess('/api/accounts/acc_1/fee', 'bo', 'POST', approve)).toMatchObject({
      status: 409,
      body: { nothingWasSent: true, ...ANOTHER_REQUEST_HOLDS_IT }
    });
    await w.call('/api/accounts/acc_1/fee/done', 'ada', 'POST', { booking: first.body.booking });
    expect((await w.callASecondProcess('/api/accounts/acc_1/fee', 'bo', 'POST', approve)).status).toBe(200);
  });

  /* RED WHEN: a refused fee leaves its company's turn held. */
  it("a call refused before any fee holds nobody's turn", async () => {
    w.accountCallShape = { intents: new Map([[1, { actions: [{ address: hex(0xc0), entryPoint: 'propose' }] }]]) };
    expect((await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', approve)).status).toBe(422);
    w.accountCallShape = {
      intents: new Map([
        [
          1,
          {
            actions: [{ address: hex(0xc0), entryPoint: 'approve' }],
            guaranteedUnshieldedOffer: undefined,
            fallibleUnshieldedOffer: undefined,
            dustActions: undefined
          }
        ]
      ])
    };
    expect((await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', approve)).status).toBe(200);
  });
});

describe("A VAULT'S START IS PAID FOR ON ITS FEE ALONE ONLY WHEN ITS OWN ROUTE WOULD SEND IT", () => {
  const START = Buffer.from([0xcc]).toString('base64');
  const heldVault = async () => {
    await w.give('ada', 1);
    await w.give('bo', 2);
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [], threshold: 2 },
      bornHeld: true
    });
    w.startedNow = false;
    w.startShape = { intents: new Map([[1, { actions: [] }]]) };
  };
  const secret = { tx: START, kind: 'vault-secret', contract: VAULT, circuit: 'setNonceSecret' };
  const copy = { tx: START, kind: 'vault-copy', contract: VAULT, circuit: 'writeSecretCopy' };

  /* RED WHEN: a first secret is paid for on a vault that already holds one. */
  it('a first secret for a vault that holds one is refused before any fee', async () => {
    await heldVault();
    w.secretNow = '5e'.repeat(32);
    expect(await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', secret)).toMatchObject({
      status: 409,
      body: { error: expect.stringMatching(/already holds a secret/u) }
    });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a first secret is paid for while the company's own start of it is still on its way. */
  it('a first secret already on its way is refused before any fee', async () => {
    await heldVault();
    const scope = await theMembersScope(w.sql, 'ada', 'acc_1');
    await w.store.at(scope).write((ops) => ops.takeClaim(`vault-start ${VAULT}:secret`, 60_000));
    expect(await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', secret)).toMatchObject({
      status: 409,
      body: { error: expect.stringMatching(/one is on its way/u) }
    });
    expect(w.sent).toEqual([]);
  });

  /* RED WHEN: a sealed copy is paid for once every copy is written. */
  it('a sealed copy for a vault already started is refused before any fee', async () => {
    await heldVault();
    w.startedNow = true;
    expect(await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', copy)).toMatchObject({
      status: 409,
      body: { error: expect.stringMatching(/already written/u) }
    });
    expect(w.sent).toEqual([]);
  });

  it("a vault's retire is paid for on its fee alone only as this vault's retire asking this company's account", async () => {
    await heldVault();
    const retire = { tx: START, kind: 'vault-retire', contract: VAULT, circuit: 'retire' };
    const calls = (vault: string) => ({
      intents: new Map([
        [
          1,
          {
            actions: [
              [vault, 'retire'],
              [hex(0xc0), 'retireVault']
            ].map(([address, c]) => ({ address, entryPoint: new TextEncoder().encode(c) }))
          }
        ]
      ])
    });
    /* RED WHEN: another vault's retire is paid for under this vault's route, so a vault is retired that nobody here asked for. */
    w.startShape = calls(hex(0xc3));
    expect([(await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', retire)).status, w.sent]).toEqual([422, []]);
    /* RED WHEN: this vault's retire is paid for as a public token taken off its list, a kind whose call must be one forgetUnshielded alone. */
    w.startShape = calls(VAULT);
    expect([
      (
        await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', {
          ...retire,
          kind: 'vault-forget',
          circuit: 'forgetUnshielded'
        })
      ).status,
      w.sent
    ]).toEqual([422, []]);
    expect([(await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', retire)).status, w.sent]).toEqual([
      200,
      ['fee for a call whose fee alone is paid here']
    ]);
  });

  /* RED WHEN: a start step is paid for on a vault pinned to another account. */
  it('a start step for a vault pinned to another account is refused before any fee', async () => {
    await heldVault();
    w.pinnedNow = hex(0xc1);
    expect((await w.call('/api/accounts/acc_1/fee', 'ada', 'POST', secret)).status).toBe(409);
    expect(w.sent).toEqual([]);
  });
});

describe('THE FEE PAYER ADDS THE FEE AND HANDS THE CALL BACK UNSENT', () => {
  /* RED WHEN: the ledger submits a call it was asked only to pay for, or releases the booking as it hands it back. */
  it('only the fee is added, nothing is submitted, and the booking stands', async () => {
    const heard: string[] = [];
    const payer = new WalletFeeSponsor(
      aWalletTheFeePayerDrives({
        balance: async (tx) => ({ tx }),
        finalize: async () => ({
          intents: new Map(),
          transactionHash: () => 'h1',
          serialize: () => new Uint8Array([1, 2, 3])
        }),
        handIn: async () => {
          heard.push('submit');
          return 'h1';
        },
        revert: async () => {
          heard.push('revert');
        }
      }),
      { perTransaction: 1_000n }
    );
    const ledger = aLaneThrough(payer);
    const added = await ledger.feeAddedTo(
      'acc_1',
      'a call',
      'finished-by-the-depositor',
      new Uint8Array([1]),
      () => null,
      async () => ({ n: 1 })
    );
    expect(added).toEqual({ tx: new Uint8Array([1, 2, 3]), transactionHash: 'h1' });
    expect(heard).toEqual([]);
    await expect(
      ledger.feeAddedTo(
        'acc_1',
        'a call',
        'finished-by-the-depositor',
        new Uint8Array([1]),
        () => 'not this one',
        async () => ({ n: 1 })
      )
    ).rejects.toMatchObject({ nothingWasSent: true, message: 'not this one' });
  });
});
