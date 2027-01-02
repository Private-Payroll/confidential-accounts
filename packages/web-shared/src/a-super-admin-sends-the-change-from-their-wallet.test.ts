import { describe, expect, it } from 'vitest';

import { raiseFromTheChain, type SuperAdminSignature } from './governance-from-the-chain.js';
import { superAdminChangeSent } from './super-admin-change-sent.js';
import {
  A,
  ACCOUNT,
  ACCOUNT_ADDRESS,
  ADD_CAROL,
  ADOPTED,
  alice,
  approvedBy,
  B,
  bob,
  C,
  companyOnChain,
  CREATED,
  doorsOf,
  LABEL,
  O,
  raise,
  REMOVE_CAROL,
  RETIRED,
  sendDoorsOf,
  sentBy,
  type World,
  world
} from './super-admins-over-a-test-chain.test-support.js';
import { lookedAtAround } from './vault-operation.test-support.js';

// A change of the super admins sent by one of their wallets: every fact read on the chain, and nothing said to fail that may still land.

/** The company where another company's keys, or earlier super admins, hold a vault the account lists. */
const withAVaultOthersHold = () => {
  const c = companyOnChain();
  const { view, ...account } = c[ACCOUNT]!;
  const listed = Uint8Array.from(Buffer.from(CREATED, 'hex'));
  return { ...c, [ACCOUNT]: { ...account, view: { ...view!, vaults: [...(view!.vaults ?? []), listed] } } };
};
const holders = (w: World, address: string) => w.contracts[address]!.committee;
const signedTwice = (w: World) => approvedBy(w, ADD_CAROL, [alice, bob]);

describe('A SUPER ADMIN SENDS THE CHANGE FROM THEIR OWN WALLET', () => {
  it('sends the account first, then every vault these super admins hold, a retired one too, and says so', async () => {
    const w = world();
    const done = await sentBy(w, await signedTwice(w));
    /* RED WHEN: a vault goes before the account, or a vault the company retired is left with the old super admins. */
    expect(w.sends).toEqual([
      { address: ACCOUNT, indexes: [0, 1] },
      { address: ADOPTED, indexes: [0, 1] },
      { address: RETIRED, indexes: [0, 1] }
    ]);
    for (const a of [ACCOUNT, ADOPTED, RETIRED]) expect(holders(w, a)).toEqual([A, B, C]);
    expect(done).toEqual({ changed: 3, left: [], notHeld: [] });
    /* RED WHEN: the person is not shown who joins and what is sent before anybody pays. */
    expect(w.shown).toEqual([
      {
        joins: [C],
        leaves: [],
        threshold: 2,
        keys: 3,
        sending: [
          "the company's account",
          "vault 1 of the 2 on the company's account",
          "vault 2 of the 2 on the company's account"
        ],
        notHeld: []
      }
    ]);
  });

  it('each update is told on the chain by a counter further on, never by an answer from before', async () => {
    const w = world();
    const looks: (readonly [boolean, boolean])[] = [];
    const takes = { path: 'chain' as const, toChain: async (tx: string) => void (await w.take(tx)) };
    await sentBy(w, await signedTwice(w), { handOver: lookedAtAround(takes, looks) });
    /* RED WHEN: an update not made is taken as made, or one made is paid a fee for again. */
    expect(looks).toEqual([ACCOUNT, ADOPTED, RETIRED].map(() => [false, true]));
  });

  it('nothing goes before the person says yes, nor while a contract these super admins hold is short of signatures', async () => {
    const w = world();
    const both = await signedTwice(w);
    /* RED WHEN: an update is sent before the person has seen the change and said yes. */
    await expect(sentBy(w, both, { shown: async () => Promise.reject(new Error('declined')) })).rejects.toThrow(
      'declined'
    );
    expect(w.sends).toEqual([]);
    const short = { ...both, signatures: both.signatures!.filter((s) => s.address !== RETIRED || s.index === 0) };
    /* RED WHEN: the account changes while a vault these super admins hold cannot follow it yet. */
    await expect(sentBy(w, short)).rejects.toMatchObject({
      why: 'not-enough',
      values: { contract: "vault 2 of the 2 on the company's account", have: 1, needed: 2 }
    });
    /* RED WHEN: a change goes while a joining key has not signed it. */
    await expect(sentBy(w, { ...both, joined: [] })).rejects.toMatchObject({
      why: 'joins-missing',
      values: { count: 1 }
    });
    expect([w.sends, w.shown]).toEqual([[], []]);
  });

  it("counts a signature only against who holds the contract on the chain, never by our service's list", async () => {
    const w = world();
    const both = await signedTwice(w);
    /* Bob's signature on the adopted vault, put under the account's name at Bob's place there. */
    const vaults: SuperAdminSignature = both.signatures!.find((s) => s.address === ADOPTED && s.index === 1)!;
    const signatures = [
      ...both.signatures!.filter((s) => s.address !== ACCOUNT || s.index === 0),
      { ...vaults, address: ACCOUNT, counter: '3' }
    ];
    /* RED WHEN: a signature our service hands over counts without verifying under the key at its place on the chain. */
    await expect(sentBy(w, { ...both, signatures })).rejects.toMatchObject({ why: 'not-enough', values: { have: 1 } });
    expect(w.sends).toEqual([]);
  });

  it('an answer that is lost is read on the chain, and the change goes on where it landed', async () => {
    const w = world();
    const both = await signedTwice(w);
    w.takes.set(ACCOUNT, 'lost');
    const done = await sentBy(w, both);
    /* RED WHEN: a send whose answer was lost is taken as not sent, though the account's counter moved. */
    expect(done).toEqual({ changed: 3, left: [], notHeld: [] });
    expect(w.sends.map((s) => s.address)).toEqual([ACCOUNT, ADOPTED, RETIRED]);
  });

  it('a change that may still land is said so, never as failed, and the next press sends only what is left', async () => {
    const w = world();
    const both = await signedTwice(w);
    w.takes.set(ADOPTED, 'never-lands');
    /* RED WHEN: an update the network may still take is said not to have been sent, or the next contract goes past it. */
    await expect(sentBy(w, both)).rejects.toMatchObject({
      why: 'may-be-sent',
      values: { contract: "vault 1 of the 2 on the company's account", says: expect.stringMatching(/did not answer/) }
    });
    expect(w.sends.map((s) => s.address)).toEqual([ACCOUNT, ADOPTED]);
    w.takes.clear();
    const again = await sentBy(w, both);
    /* RED WHEN: a contract the chain shows changed is sent, and paid for, again. */
    expect(w.sends.slice(2).map((s) => s.address)).toEqual([ADOPTED, RETIRED]);
    expect(again).toEqual({ changed: 2, left: [], notHeld: [] });
    const third = await sentBy(w, both);
    /* RED WHEN: a press with nothing left to change asks the person or anybody to pay. */
    expect([third, w.shown.length, w.sends.length]).toEqual([{ changed: 0, left: [], notHeld: [] }, 2, 4]);
  });

  it('an update that landed while the last press was gone is found on the chain and not sent again', async () => {
    const w = world();
    const both = await signedTwice(w);
    let held = '';
    const toChain = async (tx: string): Promise<void> => {
      held = tx;
      throw new Error('the window closed');
    };
    await expect(sentBy(w, both, { handOver: { path: 'chain', toChain } })).rejects.toMatchObject({
      why: 'may-be-sent'
    });
    await w.take(held);
    const again = await sentBy(w, both);
    /* RED WHEN: the counter that moved is not read before anything is sent. */
    expect(w.sends.map((s) => s.address)).toEqual([ACCOUNT, ADOPTED, RETIRED]);
    expect(again.changed).toBe(2);
  });

  it('an update that was not sent says why, and what was changed before it stays changed', async () => {
    const w = world();
    const both = await signedTwice(w);
    w.takes.set(ADOPTED, 'refused');
    /* RED WHEN: the reason an update was refused is dropped. */
    await expect(sentBy(w, both)).rejects.toMatchObject({
      why: 'not-sent',
      values: { says: expect.stringMatching(/neither our service nor this wallet paid the fee/) }
    });
    expect([holders(w, ACCOUNT), holders(w, ADOPTED)]).toEqual([
      [A, B, C],
      [A, B]
    ]);
  });

  it('a contract another change reached first stops there and is not taken as this change', async () => {
    const w = world();
    const both = await signedTwice(w);
    const other = { ...w.contracts[ACCOUNT]!, committee: [A, O], counter: 4n };
    const toChain = async (): Promise<void> => {
      w.contracts[ACCOUNT] = other;
    };
    /* RED WHEN: any move of the counter is taken as this change landing. */
    await expect(sentBy(w, both, { handOver: { path: 'chain', toChain } })).rejects.toMatchObject({
      why: 'changed-elsewhere'
    });
  });
});

describe('A VAULT THESE SUPER ADMINS DO NOT HOLD, ONE LEFT OUT, AND ONE THAT CANNOT BE READ', () => {
  it('a vault other keys hold stops nothing: it is named before anybody pays, and again at the end', async () => {
    const w = world(withAVaultOthersHold());
    const done = await sentBy(w, await signedTwice(w));
    const named = ["vault 2 of the 3 on the company's account"];
    /* RED WHEN: a vault other keys hold blocks the others, or the person is not told of it before paying. */
    expect(w.shown.map((s) => s.notHeld)).toEqual([named]);
    expect(w.sends.map((s) => s.address)).toEqual([ACCOUNT, ADOPTED, RETIRED]);
    /* RED WHEN: the change is said to be done without naming the vault that stays with other keys. */
    expect(done).toEqual({ changed: 3, left: [], notHeld: named });
    expect(holders(w, CREATED)).toEqual([O]);
  });

  it("a vault these super admins hold that the raise left out stops everything, by the account's own list on the chain", async () => {
    const w = world({ ...withAVaultOthersHold(), [CREATED]: { committee: [A, B], threshold: 2, counter: 0n } });
    const listed = w.contracts[ACCOUNT]!;
    /* Raised and approved while the page was shown a list without the vault. */
    w.contracts[ACCOUNT] = companyOnChain()[ACCOUNT]!;
    const { file } = await raiseFromTheChain(doorsOf(w, alice, { createdByTheCompany: [] }), {
      change: { ...REMOVE_CAROL, threshold: 1 },
      company: LABEL,
      account: ACCOUNT,
      summary: ''
    });
    w.contracts[ACCOUNT] = listed;
    /* RED WHEN: a vault kept from the change is not caught by the account's own list, and the rest is sent. */
    await expect(sentBy(w, file)).rejects.toMatchObject({
      why: 'not-this-change',
      values: { says: expect.stringMatching(/leaves out vault 2 of the 3 on the company's account/) }
    });
    expect([w.sends, w.shown]).toEqual([[], []]);
  });

  it('a vault that cannot be read stops everything before anybody pays, and says to try again', async () => {
    const w = world();
    const both = await signedTwice(w);
    w.unread.add(ADOPTED);
    /* RED WHEN: a vault nobody could read is passed over, and the change is sent without it. */
    await expect(sentBy(w, both)).rejects.toMatchObject({
      why: 'unread',
      values: { contract: "vault 1 of the 2 on the company's account" }
    });
    expect([w.sends, w.shown]).toEqual([[], []]);
  });
});

describe("WITH NO CHANGE NAMED, A COMPANY'S VAULTS FOLLOW ITS ACCOUNT", () => {
  /** Alice and Bob's change landed on the account alone; the two vaults are still at the old committee. */
  const behind = async () => {
    const w = world();
    const both = await signedTwice(w);
    w.takes.set(ADOPTED, 'refused');
    await sentBy(w, both).catch(() => undefined);
    w.takes.clear();
    w.sends.length = 0;
    return { w, signatures: both.signatures! };
  };
  const follow = (w: World, signatures: readonly SuperAdminSignature[]) =>
    superAdminChangeSent(sendDoorsOf(w), { company: LABEL, account: ACCOUNT_ADDRESS, change: null, signatures });

  it('sends each vault whose own holders signed, and names the one still waiting', async () => {
    const { w, signatures } = await behind();
    const done = await follow(
      w,
      signatures.filter((s) => s.address === ADOPTED)
    );
    /* RED WHEN: a vault short of signatures keeps the others from following, or is not named as left. */
    expect(w.sends.map((s) => s.address)).toEqual([ADOPTED]);
    expect(done).toEqual({ changed: 1, left: ["vault 2 of the 2 on the company's account"], notHeld: [] });
    const rest = await follow(w, signatures);
    expect(rest).toEqual({ changed: 1, left: [], notHeld: [] });
  });

  it('stops when no vault has its signatures', async () => {
    const { w } = await behind();
    /* RED WHEN: a press with no signature that counts sends anything, or ends as if it had. */
    await expect(follow(w, [])).rejects.toMatchObject({ why: 'not-enough', values: { have: 0, needed: 2 } });
    expect(w.sends).toEqual([]);
  });

  it('never installs any committee but the one holding the account on the chain', async () => {
    const w = world();
    const { file } = await raise(w);
    const both = await signedTwice(w);
    expect(file.change.kind).toBe('super-admins');
    /* The account never took the change, so signatures for it move no vault. */
    const done = await follow(w, both.signatures!);
    /* RED WHEN: a vault is moved to a committee the company's account does not hold. */
    expect([done, w.sends]).toEqual([{ changed: 0, left: [], notHeld: [] }, []]);
  });
});
