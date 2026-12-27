import * as L from '@midnightntwrk/ledger-v9';
import { CommitteeChain } from 'vaults-contracts/test/a-chain-holding-contracts-under-a-committee';
import { committeeDifference, contractsOwingAChange, seatsOf } from 'vaults-core/midnight/committee-change.js';
import { buildCommitteeChange, committeeSignaturesCounted } from 'vaults-core/midnight/company-authority.js';
import { type AuthorityRead, authorityShapeOf, type OnChainAuthority } from 'vaults-core/midnight/ledger.js';
import { refusalForCommitteeChange } from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { describe, expect, it } from 'vitest';

/* A company's committee changes after its contracts were created held by it: which contracts owe the change, how it is
 * put together from signatures made one at a time, and what the fee payer pays for, applied by the ledger's own state machine. */
const NET = 'undeployed';
const sk = (n: number) => L.signingKeyFromBip340(new Uint8Array(32).fill(n));
const vk = (n: number) => L.signatureVerifyingKey(sk(n));
const ttl = () => new Date(Date.now() + 600_000);
const sorted = (...ns: number[]) => ns.map(vk).sort((a, b) => (a.value < b.value ? -1 : 1));
const authorityOf = (committee: L.SignatureVerifyingKey[], threshold: number, counter: bigint): OnChainAuthority => ({
  committee,
  threshold,
  counter,
  hasDuplicateMembers: new Set(committee.map((k) => k.value)).size !== committee.length,
  shape: authorityShapeOf(committee, threshold)
});
const read = (
  address: string,
  committee: L.SignatureVerifyingKey[],
  threshold: number,
  counter: bigint
): AuthorityRead => ({ state: 'read', address, authority: authorityOf(committee, threshold, counter) });
const A = 'a1'.repeat(32);
const B = 'b2'.repeat(32);

const intentOf = (update: L.MaintenanceUpdate) =>
  L.Transaction.fromParts(NET, undefined, undefined, L.Intent.new(ttl()).addMaintenanceUpdate(update));
const replacing = (address: string, committee: L.SignatureVerifyingKey[], threshold: number, counter: bigint) =>
  new L.MaintenanceUpdate(
    address,
    [new L.ReplaceAuthority(new L.ContractMaintenanceAuthority(committee, threshold, counter + 1n))],
    counter
  );
const transactionOf = (built: unknown) => {
  if (!(built instanceof L.Transaction)) throw new Error('a committee change builds a transaction');
  return built;
};

const authorityAt = (chain: CommitteeChain, address: string): OnChainAuthority => {
  const held = chain.contract(address).maintenanceAuthority;
  return authorityOf([...held.committee], held.threshold, held.counter);
};
const readAt = (chain: CommitteeChain, address: string): AuthorityRead => ({
  state: 'read',
  address,
  authority: authorityAt(chain, address)
});
const withTemporaryKeyOff = (
  chain: CommitteeChain,
  address: string,
  to: { committee: L.SignatureVerifyingKey[]; threshold: number },
  signer: number
) => {
  const update = replacing(address, to.committee, to.threshold, 0n);
  const r = chain.attempt(intentOf(update.addSignature(0n, L.signData(sk(signer), update.dataToSign))));
  if (!r.ok) throw new Error(r.error);
};

describe('WHO JOINS, WHO LEAVES, AND WHICH CONTRACTS OWE THE CHANGE', () => {
  it('reads the difference between the committee now and the one to install', () => {
    const d = committeeDifference({ committee: sorted(1, 2), threshold: 1 }, { committee: sorted(2, 3), threshold: 2 });
    expect(d.joins.map((k) => k.value)).toEqual([vk(3).value]);
    expect(d.leaves.map((k) => k.value)).toEqual([vk(1).value]);
    expect(d.stays.map((k) => k.value)).toEqual([vk(2).value]);
    expect([d.thresholdNow, d.thresholdAfter]).toEqual([1, 2]);
  });

  it('OWES A CHANGE ONLY WHERE A CONTRACT CARRIES A COMMITTEE OTHER THAN THE ONE IT MUST HOLD, AND SAYS WHY FOR THE REST', () => {
    const company = { committee: sorted(1, 2), threshold: 2 };
    const { owed, notChangeable } = contractsOwingAChange(
      [
        { contract: 'account', read: read(A, sorted(1, 2), 2, 1n) },
        { contract: 'vault', read: read(B, sorted(1), 1, 1n) },
        /* A vault still held by the founding seat's one key: owed once the super admins change. */
        { contract: 'vault', read: read('c3'.repeat(32), sorted(1), 1, 0n) },
        { contract: 'vault', read: read('d4'.repeat(32), sorted(1, 2), 0, 3n) },
        { contract: 'vault', read: read('d5'.repeat(32), sorted(1, 2), 3, 3n) },
        { contract: 'vault', read: { state: 'unreachable', address: 'e5'.repeat(32), why: 'down' } },
        /* Same keys, other order: not the company's value, so it owes the change. */
        { contract: 'vault', read: read('f6'.repeat(32), [...sorted(1, 2)].reverse(), 2, 1n) }
      ],
      company
    );
    /* RED WHEN: a contract already holding the company's committee is offered a change, or one that does not hold it is not. */
    /* RED WHEN: a one-key contract at counter 0 is left out (the super admins' first change could never reach it). */
    expect(owed.map((o) => [o.address, o.counter])).toEqual([
      [B, 1n],
      ['c3'.repeat(32), 0n],
      ['f6'.repeat(32), 1n]
    ]);
    expect(owed[0]!.now).toEqual({ committee: sorted(1), threshold: 1 });
    expect(notChangeable.map((n) => n.address)).toEqual(['d4'.repeat(32), 'd5'.repeat(32), 'e5'.repeat(32)]);
    expect(notChangeable[0]!.why).toMatch(/anybody can change/);
    expect(notChangeable[1]!.why).toMatch(/nobody can ever sign a change/);
    expect(notChangeable[2]!.why).toMatch(/could not be asked/);
  });

  it('A CONTRACT HOLDING PART OF THE COMMITTEE, OR MORE THAN IT, AT THE SAME THRESHOLD OWES THE CHANGE', () => {
    /* The first change of a one-key company choosing several super admins at one: its contracts hold the first key alone. */
    const severalAtOne = { committee: sorted(1, 2), threshold: 1 };
    const prefix = sorted(1, 2).slice(0, 1);
    const { owed } = contractsOwingAChange(
      [
        { contract: 'account', read: read(A, prefix, 1, 0n) },
        { contract: 'vault', read: read(B, prefix, 1, 0n) },
        { contract: 'vault', read: read('c3'.repeat(32), [...sorted(1, 2), ...sorted(3)], 1, 2n) }
      ],
      severalAtOne
    );
    /* RED WHEN: a contract holding only the first keys of the committee, or the committee and one more, reads as already holding it. */
    expect(owed.map((o) => o.address)).toEqual([A, B, 'c3'.repeat(32)]);
  });

  it('a key signs at every seat it holds', () => {
    expect(seatsOf(vk(1), { committee: [vk(1), vk(2), vk(1)], threshold: 2 })).toEqual([0, 2]);
    expect(seatsOf(vk(3), { committee: [vk(1)], threshold: 1 })).toEqual([]);
  });
});

describe('THE CHANGE PUT TOGETHER FROM SIGNATURES MADE ONE AT A TIME, AND APPLIED BY THE LEDGER', () => {
  it('WAITS UNTIL THE COMMITTEE HOLDING IT NOW HAS SIGNED ENOUGH, THEN THE LEDGER ACCEPTS IT AND A LEAVER HOLDS NOTHING', () => {
    const chain = new CommitteeChain();
    const address = chain.deploy([vk(9)], 1);
    withTemporaryKeyOff(chain, address, { committee: sorted(1, 2, 3), threshold: 2 }, 9);
    const to = { committee: sorted(1, 2), threshold: 2 };
    const onChain = authorityAt(chain, address);
    const now = readAt(chain, address);
    const seatOf = (n: number) => onChain.committee.findIndex((k) => k.value === vk(n).value);
    const change = (signatures: { index: number; signature: L.Signature }[]) =>
      buildCommitteeChange(L, { read: now, to, signatures, network: NET, ttl: ttl(), label: 'x' });
    const unsigned = change([]);
    /* Each signer signs on their own, over bytes they could make themselves. */
    const bytes = replacing(address, to.committee, 2, 1n).dataToSign;
    const one = { index: seatOf(1), signature: L.signData(sk(1), bytes) };
    const two = { index: seatOf(2), signature: L.signData(sk(2), bytes) };
    const half = change([one]);
    expect([unsigned.have, half.have, half.required, half.unproven]).toEqual([0, 1, 2, null]);
    /* RED WHEN: a signature counts at a place whose key did not make it. */
    expect(change([{ index: seatOf(2), signature: one.signature }])).toMatchObject({ have: 0, unproven: null });
    const full = change([two, one]);
    expect(full.indexesSigned).toEqual([seatOf(1), seatOf(2)].sort());
    expect(
      refusalForCommitteeChange(transactionOf(full.unproven), { address, to, onChain, contract: 'vault' })
    ).toBeNull();
    expect(chain.apply(transactionOf(full.unproven))).toEqual({ ok: true, error: '' });
    expect(readAt(chain, address)).toEqual(read(address, to.committee, 2, 2n));
    /* RED WHEN: the one who left can still sign a change. */
    let alone = replacing(address, [vk(3)], 1, 2n);
    alone = alone
      .addSignature(0n, L.signData(sk(3), alone.dataToSign))
      .addSignature(1n, L.signData(sk(3), alone.dataToSign));
    expect(chain.attempt(intentOf(alone)).ok).toBe(false);
  });

  it('IS BUILT AS THE CHAIN WOULD TAKE IT: NONE NEEDED AT THRESHOLD ZERO, NEVER COMPLETE ABOVE THE KEYS, A CONTRACT AT ITS TARGET TOO', () => {
    const to = { committee: sorted(1, 2), threshold: 2 };
    const base = { to, signatures: [], network: NET, ttl: ttl(), label: 'the vault' };
    /* RED WHEN: the first change of a one-signer company is refused as a handover. */
    expect(buildCommitteeChange(L, { ...base, read: read(A, sorted(1), 1, 0n) }).required).toBe(1);
    /* RED WHEN: a refusal the chain would not make comes back before a fee: a threshold of zero needs no signature. */
    expect(buildCommitteeChange(L, { ...base, read: read(A, sorted(9), 0, 2n) }).unproven).not.toBeNull();
    expect(buildCommitteeChange(L, { ...base, read: read(A, sorted(8, 9), 3, 2n) })).toMatchObject({
      required: 3,
      unproven: null
    });
    /* RED WHEN: a contract already at the target is refused, so a change leaves its counter unmoved. */
    expect(buildCommitteeChange(L, { ...base, read: read(A, to.committee, 2, 2n) })).toMatchObject({
      have: 0,
      required: 2
    });
    expect(() =>
      buildCommitteeChange(L, {
        ...base,
        read: read(A, sorted(1), 1, 2n),
        to: { committee: [...sorted(1), ...sorted(1)], threshold: 2 }
      })
    ).toThrow(/will not be changed/);
  });

  it('IS COUNTED FOR THE SERVICE EXACTLY AS THE WALLET BUILDS IT, WITH NO TRANSACTION IN THE ANSWER', () => {
    const now = read(A, sorted(1, 2), 2, 4n);
    const to = { committee: sorted(1, 3), threshold: 1 };
    const [first, second] = now.state === 'read' ? now.authority.committee : [];
    const keyOf = (k: { value: string } | undefined) => (k?.value === vk(1).value ? sk(1) : sk(2));
    const signedAt = (counter: bigint) => {
      const { dataToSign } = replacing(A, to.committee, to.threshold, counter);
      return [first, second].map((k, index) => ({ index, signature: L.signData(keyOf(k), dataToSign) }));
    };
    const asked = { read: now, to, label: 'the vault' };
    for (const signatures of [[], signedAt(4n).slice(0, 1), signedAt(4n), signedAt(3n)]) {
      const { unproven, ...whole } = buildCommitteeChange(L, { ...asked, signatures, network: NET, ttl: ttl() });
      /* RED WHEN: the service counts a signature the wallet's own build does not, or hands a transaction on. */
      expect(committeeSignaturesCounted(L, { ...asked, signatures })).toEqual(whole);
      expect(unproven === null).toBe(whole.have < 2);
    }
    /* RED WHEN: signatures made at a counter the chain has left are kept. */
    expect(committeeSignaturesCounted(L, { ...asked, signatures: signedAt(3n) }).have).toBe(0);
    /* RED WHEN: counting alone drops a refusal the build makes. */
    const unread: AuthorityRead = { state: 'unreachable', address: A, why: 'down' };
    expect(() => committeeSignaturesCounted(L, { ...asked, read: unread, signatures: [] })).toThrow(
      /could not be asked/
    );
    expect(() => committeeSignaturesCounted(L, { ...asked, to: { ...to, threshold: 3 }, signatures: [] })).toThrow(
      /will not be changed/
    );
  });
});

describe('WHAT THE FEE PAYER PAYS FOR', () => {
  const to = { committee: sorted(1, 2), threshold: 2 };
  const onChain = authorityOf(sorted(1, 3), 1, 4n);
  const tx = (
    address: string,
    committee: L.SignatureVerifyingKey[],
    threshold: number,
    counter: bigint,
    sign = true,
    extra = false
  ) => {
    const updates: L.SingleUpdate[] = [
      new L.ReplaceAuthority(new L.ContractMaintenanceAuthority(committee, threshold, counter + 1n))
    ];
    if (extra)
      updates.push(new L.ReplaceAuthority(new L.ContractMaintenanceAuthority(committee, threshold, counter + 1n)));
    let u = new L.MaintenanceUpdate(address, updates, counter);
    if (sign) u = u.addSignature(0n, L.signData(sk(1), u.dataToSign));
    return intentOf(u);
  };
  const expected = { address: A, to, onChain, contract: 'vault' as const };

  it("pays for exactly the company's committee installed against the counter on the chain, signed enough", () => {
    expect(refusalForCommitteeChange(tx(A, to.committee, 2, 4n), expected)).toBeNull();
  });

  it('REFUSES ANOTHER CONTRACT, ANOTHER COMMITTEE OR THRESHOLD, A STALE COUNTER, TWO CHANGES, OR TOO FEW SIGNATURES', () => {
    /* Each RED WHEN its own check is removed. */
    expect(refusalForCommitteeChange(tx(B, to.committee, 2, 4n), expected)).toMatch(/changes a different contract/);
    expect(refusalForCommitteeChange(tx(A, sorted(1, 3), 2, 4n), expected)).toMatch(/not the committee asked for/);
    expect(refusalForCommitteeChange(tx(A, to.committee, 1, 4n), expected)).toMatch(/not the committee asked for/);
    expect(refusalForCommitteeChange(tx(A, to.committee, 2, 3n), expected)).toMatch(/built against counter 3/);
    expect(refusalForCommitteeChange(tx(A, to.committee, 2, 4n, true, true), expected)).toMatch(/more than one change/);
    expect(refusalForCommitteeChange(tx(A, to.committee, 2, 4n, false), expected)).toMatch(
      /fewer signatures than the 1/
    );
    const twoNeeded = authorityOf(sorted(1, 3), 2, 4n);
    expect(refusalForCommitteeChange(tx(A, to.committee, 2, 4n), { ...expected, onChain: twoNeeded })).toMatch(
      /fewer signatures than the 2/
    );
    /* RED WHEN: several super admins at a threshold of one, which the company may choose, are refused at this door. */
    const severalAtOne = { committee: sorted(1, 2), threshold: 1 };
    expect(
      refusalForCommitteeChange(tx(A, severalAtOne.committee, 1, 4n), { ...expected, to: severalAtOne })
    ).toBeNull();
  });

  it("PAYS FOR THE FIRST CHANGE OF A ONE-SIGNER COMPANY BORN HELD, SIGNED BY ITS FOUNDING SIGNER'S KEY, AND THE LEDGER APPLIES IT", () => {
    const chain = new CommitteeChain();
    /* The account and a vault of a company whose founding signer, key 1, holds both from their first transaction. */
    const account = chain.deploy([vk(1)], 1);
    const vault = chain.deploy([vk(1)], 1);
    for (const address of [account, vault]) {
      const now = authorityAt(chain, address);
      expect([now.shape, now.counter]).toEqual(['one-key', 0n]);
      const update = replacing(address, to.committee, 2, 0n);
      const change = intentOf(update.addSignature(0n, L.signData(sk(1), update.dataToSign)));
      /* RED WHEN: a one-key contract at counter 0 is refused as one still owed its handover. */
      expect(
        refusalForCommitteeChange(change, {
          address,
          to,
          onChain: now,
          contract: address === account ? 'account' : 'vault'
        })
      ).toBeNull();
      expect(chain.apply(change)).toEqual({ ok: true, error: '' });
      expect(readAt(chain, address)).toEqual(read(address, to.committee, 2, 1n));
    }
  });
});
