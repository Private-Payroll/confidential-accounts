/** A change of who holds a vault's contracts is kept, handed back and sent only on a device's request, over the routes with the chain stood in. */
import { ContractMaintenanceAuthority, MaintenanceUpdate, ReplaceAuthority } from '@midnightntwrk/ledger-v9';
import { ANOTHER_REQUEST_HOLDS_IT } from 'vaults-core/core/another-request-holds-it.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import {
  SUPER_ADMIN_HEADER,
  superAdminHeaderFor,
  superAdminRequestBytes
} from 'vaults-core/midnight/super-admin-request.js';
import { updateIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { describe, expect, it } from 'vitest';

import { NONE_COUNTS } from './committee-signatures-kept.js';
import { hex, key, LABEL, theVaultRoutes, VAULT } from './company-vaults.test-support.js';

const w = theVaultRoutes();
const signaturesKept = (address: string) => w.keep.at('acc_1').read((r) => r.getCommitteeSignatures(address));

describe("A CHANGE OF WHO HOLDS THE CONTRACTS: KEPT AND HANDED BACK, AND SENT ONLY ON A DEVICE'S REQUEST", () => {
  const ACCOUNT = hex(0xc0);
  const to = { committee: [key(1), key(2)], threshold: 2 };
  /* A change to key 1 and key 2 has landed on the account; the vault is still held by key 1 alone. */
  const behind = async () => {
    await w.keep.companyVault({
      accountId: 'acc_1',
      vault: VAULT,
      deployedAt: '',
      deployRef: 'r',
      intended: { committee: [key(1)], threshold: 1 },
      bornHeld: true
    });
    w.authority = { committee: [key(1)], threshold: 1, counter: 1n };
    w.accountAuthority = { ...to, counter: 2n };
  };
  let assembled: { address: string; indexes: number[] }[];
  /* The builder stood in: a signature spelled 'bad' is one that does not verify, and a place past the committee counts for nothing. */
  const standIn = () => {
    assembled = [];
    w.assembleDep = async ({ read, signatures }) => {
      const holders = read.state === 'read' ? read.authority.committee : [];
      const byPlace = new Map<number, (typeof signatures)[number]>();
      for (const x of signatures)
        if (x.signature.value !== 'bad' && x.index < holders.length && !byPlace.has(x.index)) byPlace.set(x.index, x);
      const counted = [...byPlace.values()].sort((m, n) => m.index - n.index);
      const required = read.state === 'read' ? read.authority.threshold : 99;
      assembled.push({ address: read.address, indexes: counted.map((x) => x.index) });
      return {
        have: counted.length,
        required,
        indexesSigned: counted.map((x) => x.index),
        counted,
        proven: counted.length >= required ? new Uint8Array([0xcc]) : null
      };
    };
  };
  /* What the fee payer reads the sent bytes as: one update of `address` at `counter`, installing `to`, signed once. */
  const updateOf = (address: string, counter: bigint, installs = to) =>
    updateIn(
      new MaintenanceUpdate(
        address,
        [new ReplaceAuthority(new ContractMaintenanceAuthority(installs.committee, installs.threshold, counter + 1n))],
        counter
      ).addSignature(0n, { tag: 'schnorr', value: 'aa'.repeat(64) })
    );
  let checked: (string | null)[];
  const paying = () => {
    checked = [];
    w.sendVault = async (_a, what, _arrival, bytes, check, readBytes) => {
      const refusal = await check(await readBytes(bytes));
      checked.push(refusal);
      if (refusal !== null) throw new NothingWasSent(refusal);
      w.sent.push(what);
      return { ref: 'r', at: 'now', transactionHash: 'h' };
    };
  };
  const sig = (address: string, counter = '1', index = 0, value = 'ab') => ({
    address,
    counter,
    index,
    signature: { tag: 'schnorr', value }
  });
  const keep = (as: string, body: unknown) =>
    w.call('/api/accounts/acc_1/committee-change/signatures', as, 'POST', body);
  const sendNow = (as: string, body: unknown) => w.call('/api/accounts/acc_1/committee-change/send', as, 'POST', body);

  it('LISTS EVERY VAULT NOT HOLDING THE COMMITTEE THAT HOLDS THE ACCOUNT ON THE CHAIN, AND NEVER THE ACCOUNT ITSELF', async () => {
    await behind();
    const r = await w.call('/api/accounts/acc_1/committee-change', 'ada');
    expect(r.status).toBe(200);
    /* RED WHEN: the committee offered is made anywhere but from the account's on the chain. */
    expect(r.body).toEqual({
      company: ACCOUNT,
      label: LABEL,
      to,
      why: null,
      notChangeable: [],
      contracts: [
        {
          contract: 'vault',
          address: VAULT,
          counter: '1',
          now: { committee: [key(1)], threshold: 1 },
          signedIndexes: [],
          required: 1
        }
      ]
    });
    expect((await w.call('/api/accounts/acc_1/committee-change', 'carol')).status).toBe(404);
  });

  it('KEEPS WHAT VERIFIES, BY ITS PLACE ON THE COMMITTEE, NAMES NO SEAT, AND SENDS NOTHING', async () => {
    await behind();
    standIn();
    const r = await keep('ada', { to, signatures: [sig(VAULT, '1', 0), sig(VAULT, '1', 3)] });
    expect(r.body.results).toEqual([{ address: VAULT, state: 'kept', have: 1, required: 1, indexesSigned: [0] }]);
    /* RED WHEN: keeping a signature sends the update - a send is a device's to ask for. */
    expect(w.sent).toEqual([]);
    /* RED WHEN: anything but the place and the signature is kept, or a signature that counts for nothing is kept. */
    expect(await signaturesKept(VAULT)).toEqual({
      accountId: 'acc_1',
      address: VAULT,
      counter: '1',
      sentAt: null,
      proposed: [{ to, signatures: [{ index: 0, signature: { tag: 'schnorr', value: 'ab' } }] }]
    });
    expect(JSON.stringify(await signaturesKept(VAULT))).not.toMatch(/seat/);
    expect((await w.call('/api/accounts/acc_1/committee-change', 'ada')).body.contracts[0].signedIndexes).toEqual([0]);
  });

  it('NO SIGNATURE IS REFUSED FOR A ROLE, A SEAT OR A SIGNER, AND ANY COMMITTEE THE INSTALL RULE ALLOWS IS TAKEN', async () => {
    await behind();
    standIn();
    /* No member has given vault keys, and a different committee is proposed: a change of the super admins in progress. */
    const proposed = { committee: [key(4), key(5)], threshold: 1 };
    /* RED WHEN: a signature is kept only from a seat, a signer, or for the committee the service would have chosen. */
    const r = await keep('bo', { to: proposed, signatures: [sig(VAULT, '1', 0)] });
    expect(r.body.results[0]).toMatchObject({ state: 'kept', have: 1 });
    expect((await signaturesKept(VAULT))!.proposed.map((x) => x.to)).toEqual([proposed]);
    /* And the same place's later signature, for another committee, replaces its earlier one. */
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0, 'cd')] });
    expect((await signaturesKept(VAULT))!.proposed.map((x) => x.to)).toEqual([to]);
  });

  it('HANDS BACK EVERY SIGNATURE KEPT FOR THE COMPANY, WITH THE COMMITTEE IT IS OVER, TO A MEMBER', async () => {
    await behind();
    standIn();
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
    /* RED WHEN: the route stops handing signatures back - a device then has only its own file to count from. */
    expect((await w.call('/api/accounts/acc_1/committee-change/signatures', 'bo')).body).toEqual({
      signatures: [{ address: VAULT, counter: '1', index: 0, signature: { tag: 'schnorr', value: 'ab' }, to }],
      /* No change of the super admins is kept until its raiser's signature counts. */
      changes: []
    });
    expect((await w.call('/api/accounts/acc_1/committee-change/signatures', 'carol')).status).toBe(404);
  });

  it("TWO COMPANIES NAMING ONE ADDRESS KEEP THEIR SIGNATURES APART, AND NEITHER LISTS OR REPLACES THE OTHER'S", async () => {
    await behind();
    standIn();
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
    /* Another company's record of signatures at the same address, at the same counter. */
    await w.keep.committeeSignatures({
      accountId: 'acc_2',
      address: VAULT,
      counter: '1',
      sentAt: null,
      proposed: [
        {
          to: { committee: [key(7)], threshold: 1 },
          signatures: [{ index: 0, signature: { tag: 'schnorr', value: 'ef' } }]
        }
      ]
    });
    /* RED WHEN: signatures are kept by address alone - the other company's write then replaces this one's, and moves them out of its list. */
    expect((await signaturesKept(VAULT))!.proposed.map((x) => x.to)).toEqual([to]);
    expect((await w.call('/api/accounts/acc_1/committee-change/signatures', 'ada')).body.signatures).toEqual([
      { address: VAULT, counter: '1', index: 0, signature: { tag: 'schnorr', value: 'ab' }, to }
    ]);
    expect((await w.call('/api/accounts/acc_1/committee-change', 'ada')).body.contracts[0].signedIndexes).toEqual([0]);
  });

  it("KEEPS NOTHING FOR A COMMITTEE NO CONTRACT CAN HOLD, A CONTRACT NOT THE COMPANY'S, OR A COUNTER THE CHAIN HAS MOVED PAST", async () => {
    await behind();
    standIn();
    /* RED WHEN: a committee the one install rule refuses is kept for. */
    const twice = await keep('ada', { to: { committee: [key(1), key(1)], threshold: 1 }, signatures: [sig(VAULT)] });
    expect(twice).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    /* RED WHEN: a vault is taken as this company's because its deployer pinned it to the account, which the account's
     * own list of vaults on the chain does not bear out. */
    const theirs = await keep('ada', { to, signatures: [sig(hex(0xee))] });
    expect(theirs.body.results[0]).toMatchObject({
      state: 'refused',
      error: expect.stringMatching(/does not list a vault there/)
    });
    expect((await sendNow('ada', { address: hex(0xee), counter: '1', to })).body.error).toMatch(
      /does not list a vault there/
    );
    const moved = await keep('ada', { to, signatures: [sig(VAULT, '0')] });
    expect(moved.body.results[0].error).toMatch(/has been changed since these signatures were made/);
    expect(await signaturesKept(VAULT)).toBeNull();
    expect((await keep('ada', { to, signatures: [{ ...sig(VAULT), seat: 0 }] })).status).toBe(400);
    expect((await keep('carol', { to, signatures: [sig(VAULT)] })).status).toBe(404);
  });

  it('SENDS ONLY WHEN A DEVICE ASKS, AND ONLY ONCE THE SIGNATURES THAT VERIFY REACH THE THRESHOLD ON THE CHAIN', async () => {
    await behind();
    standIn();
    paying();
    w.startShape = updateOf(VAULT, 1n);
    /* RED WHEN: the fee is paid before the verifying signatures reach the threshold of the committee holding the vault. */
    const short = await sendNow('ada', {
      address: VAULT,
      counter: '1',
      to,
      signatures: [sig(VAULT, '1', 0, 'bad')].map(({ index, signature }) => ({ index, signature }))
    });
    expect(short).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(short.body.error).toMatch(/0 of the 1 signatures/);
    expect(w.sent).toEqual([]);
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
    const r = await sendNow('bo', { address: VAULT, counter: '1', to });
    expect(r).toMatchObject({ status: 200, body: { state: 'sent', txRef: 'r', have: 1, required: 1 } });
    /* RED WHEN: the fee is paid without `refusalForCommitteeChange` reading the transaction. */
    expect(checked).toEqual([null]);
    expect(w.sent).toEqual([`changing the committee holding vault ${VAULT}`]);
    /* RED WHEN: a counter the chain is not at is sent at. */
    expect((await sendNow('ada', { address: VAULT, counter: '0', to })).body.error).toMatch(
      /is at counter 1 on the chain, not 0/
    );
  });

  it('SENDS AT ONE COUNTER ONCE, WHICH A SECOND PROCESS OF THE SERVICE SEES TOO; A SEND THAT SENT NOTHING FREES IT', async () => {
    await behind();
    standIn();
    w.startShape = updateOf(VAULT, 1n);
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
    w.sendVault = async () => {
      throw new NothingWasSent('the fee payer could not pay. Nothing was sent.');
    };
    expect(await sendNow('ada', { address: VAULT, counter: '1', to })).toMatchObject({
      status: 422,
      body: { nothingWasSent: true }
    });
    /* RED WHEN: a send that sent nothing leaves the counter marked as sent, and the next request does nothing. */
    w.sendVault = async (_a, what) => {
      w.sent.push(what);
      throw new Error('the node did not answer');
    };
    expect(await sendNow('ada', { address: VAULT, counter: '1', to })).toMatchObject({
      status: 502,
      body: { nothingWasSent: false }
    });
    expect(w.sent).toHaveLength(1);
    /* RED WHEN: an update that may have landed is sent again at the same counter - the chain charges for the second and refuses it. */
    expect((await sendNow('bo', { address: VAULT, counter: '1', to })).body.error).toMatch(
      /was sent and the chain has not shown it yet/
    );
    /* A second process of the same service, over the same store, refuses it too: the mark is kept with the signatures. */
    const r = await w.callASecondProcess('/api/accounts/acc_1/committee-change/send', 'ada', 'POST', {
      address: VAULT,
      counter: '1',
      to
    });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/was sent and the chain has not shown it yet/);
    expect(w.sent).toHaveLength(1);
  });

  it('TWO REQUESTS AT ONCE FOR ONE CONTRACT SEND IT ONCE', async () => {
    await behind();
    standIn();
    const slow = w.assembleDep!;
    w.assembleDep = async (input) => {
      await new Promise((r) => setTimeout(r, 20));
      return slow(input);
    };
    await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
    w.sendVault = async (_a, what) => {
      w.sent.push(what);
      return { ref: 'r', at: 'now', transactionHash: 'h' };
    };
    const both = await Promise.all([
      sendNow('ada', { address: VAULT, counter: '1', to }),
      sendNow('bo', { address: VAULT, counter: '1', to })
    ]);
    /* RED WHEN: the two are put together and sent side by side. */
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(w.sent).toHaveLength(1);
    /* RED WHEN: the second is not answered as held by another request, with the code a client asks again on. */
    const held = both.find((r) => r.status === 409)!;
    expect(held.body).toMatchObject({ nothingWasSent: true, ...ANOTHER_REQUEST_HOLDS_IT });
    expect(held.body.error).toMatch(
      /another request is changing who holds this contract right now.*Try again in a moment/u
    );
  });

  it('WITHOUT A CHANGE OF THE SUPER ADMINS, AN UPDATE IS SENT ONLY TO THE COMMITTEE HOLDING THE ACCOUNT ON THE CHAIN', async () => {
    await behind();
    standIn();
    const other = { committee: [key(1), key(3)], threshold: 2 };
    await keep('ada', { to: other, signatures: [sig(VAULT, '1', 0)] });
    /* RED WHEN: a key enters a contract by an update no change of the super admins carries. */
    const r = await sendNow('ada', { address: VAULT, counter: '1', to: other });
    expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
    expect(r.body.error).toMatch(/only to the committee holding the company's account on the chain now/);
    expect(w.sent).toEqual([]);
  });

  describe('WITH A CHANGE OF THE SUPER ADMINS', () => {
    const L = () => import('@midnightntwrk/ledger-v9');
    const secret = (n: number) => new Uint8Array(32).fill(n);
    const SALT = 'a5'.repeat(32);
    /* The change from key 1 alone to key 1 and key 2, raised with the account at counter 1, naming the account and the vault. */
    const change = {
      kind: 'super-admins' as const,
      from: { committee: [key(1)], threshold: 1 },
      ...to,
      contracts: [
        { contract: 'account' as const, address: ACCOUNT, counter: '1' },
        { contract: 'vault' as const, address: VAULT, counter: '1' }
      ]
    };
    const joinedBy2 = async () => {
      const { superAdminChangeBytes } = await import('midnight-identity/profile/committee-sign');
      const l = await L();
      const sk = l.signingKeyFromBip340(secret(2));
      expect(l.signatureVerifyingKey(sk).value).toBe(key(2).value);
      return { key: key(2), signature: l.signData(sk, superAdminChangeBytes(LABEL, ACCOUNT, SALT, change)).value };
    };
    const withChange = (joined: unknown[]) => ({ company: LABEL, salt: SALT, change, joined });

    it("A VAULT'S UPDATE GOES ONLY ONCE THE ACCOUNT HOLDS THE CHANGE'S COMMITTEE ON THE CHAIN, PAST THE COUNTER IT WAS RAISED AT", async () => {
      await behind();
      standIn();
      w.accountAuthority = { committee: [key(1)], threshold: 1, counter: 1n };
      await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
      const joined = [await joinedBy2()];
      /* RED WHEN: a vault's update is sent before the account's has landed. */
      const early = await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange(joined) });
      expect(early.body.error).toMatch(/does not yet hold this committee on the chain/);
      expect(w.sent).toEqual([]);
      w.accountAuthority = { ...to, counter: 2n };
      expect(
        (await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange(joined) })).body
      ).toMatchObject({ state: 'sent' });
    });

    it("A VAULT'S UPDATE IS NOT SENT WHILE THE ACCOUNT IS PAST THE RAISE ON ANOTHER COMMITTEE", async () => {
      await behind();
      standIn();
      /* Another change moved the account past the counter this one was raised at, to a committee that is not this one. */
      w.accountAuthority = { committee: [key(1), key(3)], threshold: 2, counter: 2n };
      await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
      /* RED WHEN: the account's committee is not compared with the one the change installs. */
      const r = await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([await joinedBy2()]) });
      expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(r.body.error).toMatch(/does not yet hold this committee on the chain/);
      expect(w.sent).toEqual([]);
    });

    it("A VAULT'S UPDATE IS NOT SENT WHILE THE ACCOUNT HOLDS THE CHANGE'S COMMITTEE AT A COUNTER NOT PAST THE RAISE", async () => {
      await behind();
      standIn();
      /* The account holds the committee the change installs, at the counter the change was raised at: not the change landing. */
      w.accountAuthority = { ...to, counter: 1n };
      await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
      /* RED WHEN: the account's counter is not compared with the counter the change was raised at. */
      const r = await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([await joinedBy2()]) });
      expect(r).toMatchObject({ status: 409, body: { nothingWasSent: true } });
      expect(r.body.error).toMatch(/does not yet hold this committee on the chain/);
      expect(w.sent).toEqual([]);
    });

    it('REFUSES AN UPDATE WHOSE JOINING KEYS HAVE NOT ALL SIGNED THE CHANGE, PER CONTRACT, AGAINST ITS COMMITTEE ON THE CHAIN', async () => {
      await behind();
      standIn();
      await keep('ada', { to, signatures: [sig(VAULT, '1', 0)] });
      /* Key 2 is not on the vault's committee, so it joins the vault, whatever the account holds. RED WHEN: joins are not checked. */
      const unsigned = await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([]) });
      expect(unsigned.body.error).toMatch(
        /1 key this update puts on vault .* has not signed the change with its own key/
      );
      /* RED WHEN: a joining signature over other bytes is taken. */
      const forged = {
        key: key(2),
        signature: (await joinedBy2()).signature.replace(/^./u, (c) => (c === '0' ? '1' : '0'))
      };
      expect(
        (await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([forged]) })).body.error
      ).toMatch(/has not signed the change/);
      expect(w.sent).toEqual([]);
      expect(
        (await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([await joinedBy2()]) })).body
      ).toMatchObject({ state: 'sent' });
    });

    it('SENDS THE UPDATE OF A CONTRACT ALREADY HOLDING THE COMMITTEE, SO EVERY COUNTER MOVES', async () => {
      await behind();
      standIn();
      w.authority = { ...to, counter: 1n };
      await keep('ada', { to, signatures: [sig(VAULT, '1', 0), sig(VAULT, '1', 1)] });
      /* RED WHEN: a contract already at the change's committee is refused - an older signed update could then still land on it. */
      const r = await sendNow('ada', { address: VAULT, counter: '1', to, change: withChange([]) });
      expect(r.body).toMatchObject({ state: 'sent', have: 2, required: 2 });
    });

    it('REFUSES A CHANGE THAT DOES NOT NAME THE CONTRACT, OR DOES NOT NAME THE ACCOUNT FIRST, OR INSTALLS ANOTHER COMMITTEE', async () => {
      await behind();
      standIn();
      const joined = [await joinedBy2()];
      const named = (contracts: typeof change.contracts) => ({
        ...withChange(joined),
        change: { ...change, contracts }
      });
      expect(
        (await sendNow('ada', { address: VAULT, counter: '1', to, change: named([change.contracts[0]!]) })).body.error
      ).toMatch(/does not name vault/);
      expect(
        (
          await sendNow('ada', {
            address: VAULT,
            counter: '1',
            to,
            change: named([change.contracts[1]!, change.contracts[0]!])
          })
        ).body.error
      ).toMatch(/does not name the company's account first/);
      expect(
        (
          await sendNow('ada', {
            address: VAULT,
            counter: '1',
            to: { committee: [key(1), key(3)], threshold: 2 },
            change: withChange(joined)
          })
        ).body.error
      ).toMatch(/not the one this change installs/);
      expect(w.sent).toEqual([]);
    });
  });

  it("NO CHANGE CARRIES A BAR: NO VAULT'S THRESHOLD OR BAND REACHES WHAT A CHANGE IS PUT TOGETHER FROM", async () => {
    await behind();
    const given: [string, string[]][] = [];
    w.assembleDep = async (input) => {
      given.push([input.read.address, Object.keys(input).sort()]);
      return { have: 0, required: 1, indexesSigned: [], counted: [], proven: null };
    };
    w.acc1VaultThresholds = [
      { vault: VAULT, threshold: 3 },
      { vault: hex(0xdd), threshold: 4 }
    ];
    await keep('ada', { to, signatures: [sig(ACCOUNT, '2'), sig(VAULT)] });
    /* RED WHEN: a vault's threshold, the account's highest bar or a band is handed to what puts the change together. */
    expect(given).toEqual([
      [ACCOUNT, ['label', 'read', 'signatures', 'to']],
      [VAULT, ['label', 'read', 'signatures', 'to']]
    ]);
  });

  it('KEEPS NOTHING WHEN NO SIGNATURE GIVEN COUNTS, ON EITHER ROUTE', async () => {
    await behind();
    standIn();
    /* RED WHEN: a request whose signatures count for nothing still grows what is kept for the company. */
    expect((await keep('ada', { to, signatures: [sig(VAULT, '1', 0, 'bad')] })).body.results[0]).toMatchObject({
      state: 'refused',
      error: NONE_COUNTS
    });
    expect(
      (
        await sendNow('ada', {
          address: VAULT,
          counter: '1',
          to,
          signatures: [{ index: 0, signature: { tag: 'schnorr', value: 'bad' } }]
        })
      ).status
    ).toBe(409);
    expect(await signaturesKept(VAULT)).toBeNull();
  });

  it('A PLACE SIGNS FOR ONE CHANGE AT A TIME, SO CHANGES ITS SIGNERS ABANDONED NEVER STAND IN THE WAY OF ANOTHER', async () => {
    await behind();
    standIn();
    const proposed = (n: number) => ({ committee: [key(1), key(n)], threshold: 1 });
    const kept = async (address: string) => (await signaturesKept(address))!.proposed.map((x) => x.to);
    await keep('ada', { to: proposed(3), signatures: [sig(ACCOUNT, '2', 0)] });
    await keep('bo', { to: proposed(4), signatures: [sig(ACCOUNT, '2', 1)] });
    expect(await kept(ACCOUNT)).toEqual([proposed(3), proposed(4)]);
    /* RED WHEN: a place's newer signature leaves its older one kept, so changes nobody will finish pile up for the contract. */
    for (let n = 5; n < 16; n += 1)
      expect((await keep('ada', { to: proposed(n), signatures: [sig(ACCOUNT, '2', 0)] })).body.results[0].state).toBe(
        'kept'
      );
    expect(await kept(ACCOUNT)).toEqual([proposed(4), proposed(15)]);
    /* RED WHEN: a vault keeps a change the account does not hold, which the vault's update can never be sent to. */
    w.authority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
    await keep('ada', { to: proposed(6), signatures: [sig(VAULT, '1', 0)] });
    await keep('bo', { to, signatures: [sig(VAULT, '1', 1)] });
    expect(await kept(VAULT)).toEqual([to]);
  });

  it('A SUPER ADMIN WITH NO SEAT KEEPS SIGNATURES AND READS THEM BACK WITH A REQUEST ITS KEY ON THE COMMITTEE SIGNED', async () => {
    await behind();
    standIn();
    const L = await import('@midnightntwrk/ledger-v9');
    const secret = L.sampleSigningKey();
    const mine = L.signatureVerifyingKey(secret);
    w.accountAuthority = { committee: [mine], threshold: 1, counter: 2n };
    const header = superAdminHeaderFor({
      key: mine,
      signature: L.signData(secret, superAdminRequestBytes('acc_1', 'carol', ACCOUNT)).value
    });
    const asCarol = (path: string, method = 'GET', body?: unknown) =>
      fetch(w.base + path, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-person': 'carol', [SUPER_ADMIN_HEADER]: header },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }).then(async (r) => ({ status: r.status, body: await r.json() }));
    /* RED WHEN: the four routes still admit only members, so a super admin with no seat can neither keep nor read a change. */
    expect((await asCarol('/api/accounts/acc_1/committee-change')).status).toBe(200);
    expect(
      (await asCarol('/api/accounts/acc_1/committee-change/signatures', 'POST', { to, signatures: [sig(VAULT)] })).body
        .results?.[0]
    ).toMatchObject({ state: 'kept' });
    expect((await asCarol('/api/accounts/acc_1/committee-change/signatures')).status).toBe(200);
    expect((await w.call('/api/accounts/acc_1/committee-change/signatures', 'carol')).status).toBe(404);
  });

  it("A KEY WITH NO SEAT IS LET IN AS JOINING ONLY ONCE A CHANGE NAMING IT IS KEPT, RAISED BY A KEY ON THE CHAIN'S COMMITTEE", async () => {
    await behind();
    standIn();
    const L = await import('@midnightntwrk/ledger-v9');
    const { superAdminChangeBytes } = await import('midnight-identity/profile/committee-sign');
    const [raiserSecret, joinerSecret] = [L.sampleSigningKey(), L.sampleSigningKey()];
    const [raiser, joiner] = [L.signatureVerifyingKey(raiserSecret), L.signatureVerifyingKey(joinerSecret)].map(
      (k) => ({ tag: 'schnorr', value: String(k.value).toLowerCase() })
    );
    w.accountAuthority = { committee: [raiser!], threshold: 1, counter: 2n };
    const asWho =
      (secret: ReturnType<typeof L.sampleSigningKey>, signingKey: { tag: string; value: string }, person: string) =>
      (path: string, method = 'GET', body?: unknown) =>
        fetch(w.base + path, {
          method,
          headers: {
            'content-type': 'application/json',
            'x-test-person': person,
            [SUPER_ADMIN_HEADER]: superAdminHeaderFor({
              key: signingKey,
              signature: L.signData(secret, superAdminRequestBytes('acc_1', person, ACCOUNT)).value
            })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const asJoiner = asWho(joinerSecret, joiner!, 'dana');
    /* RED WHEN: a key on no committee and in no kept change is let in. */
    expect((await asJoiner('/api/accounts/acc_1/committee-change')).status).toBe(403);
    const change = {
      kind: 'super-admins' as const,
      from: { committee: [raiser!], threshold: 1 },
      committee: [raiser!, joiner!].sort((a, b) => (a.value < b.value ? -1 : 1)),
      threshold: 1,
      contracts: [{ contract: 'account' as const, address: ACCOUNT, counter: '2' }]
    };
    const salt = '5a'.repeat(32);
    const signature = L.signData(raiserSecret, superAdminChangeBytes('co_label', ACCOUNT, salt, change)).value;
    const raised = await asWho(raiserSecret, raiser!, 'carol')('/api/accounts/acc_1/committee-change/raise', 'POST', {
      company: 'co_label',
      salt,
      change,
      raisedBy: { key: raiser, signature }
    });
    expect(raised).toMatchObject({ status: 200, body: { state: 'kept' } });
    /* RED WHEN: the change kept on the service does not let in the key it adds. */
    expect((await asJoiner('/api/accounts/acc_1/committee-change')).status).toBe(200);
    const kept = (await asJoiner('/api/accounts/acc_1/committee-change/signatures')).body.changes;
    expect(kept.map((c: { chainId: string }) => c.chainId)).toEqual([raised.body.chainId]);
  });
});
