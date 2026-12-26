import { schnorr } from '@noble/curves/secp256k1.js';
import { describe, expect, it } from 'vitest';

import {
  COMMITTEE_CHANGE_REFUSAL,
  type CommitteeChangeDoors,
  committeeChangeRefusal,
  type CommitteeChangeView,
  type CommitteeTarget,
  contractsForMe,
  NothingToSign,
  signCommitteeChangeOnDevice
} from './committee-change-on-device.js';

/* A super admin's own device, asked to sign the change that brings the contracts to its committee: what it checks before
 * its wallet is asked, and which contracts it asks about. */
/** Wallet key `n`: the x-only public key of a secret made of one repeated byte, a key the chain builds a committee with. */
const k = (n: number) => ({
  tag: 'schnorr',
  value: Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex')
});
/* The account is held on the chain by keys 1 and 2 at two: the super admins. */
const TARGET: CommitteeTarget = { account: { committee: [k(1), k(2)], threshold: 2 }, inProgress: null };
const VAULT = 'ab'.repeat(32);
/* The company's account, and the label it carries. */
const COMPANY = 'c0'.repeat(32);
const LABEL = `co_${'c1'.repeat(32)}`;

const view = (over: Partial<CommitteeChangeView> = {}): CommitteeChangeView => ({
  company: COMPANY,
  label: LABEL,
  to: { committee: [k(1), k(2)], threshold: 2 },
  why: null,
  contracts: [
    {
      contract: 'account',
      address: COMPANY,
      counter: '1',
      now: { committee: [k(1)], threshold: 1 },
      signedIndexes: [],
      required: 1
    },
    {
      contract: 'vault',
      address: VAULT,
      counter: '3',
      now: { committee: [k(1), k(3)], threshold: 2 },
      signedIndexes: [0],
      required: 2
    },
    {
      contract: 'vault',
      address: 'dd'.repeat(32),
      counter: '2',
      now: { committee: [k(3), k(4)], threshold: 1 },
      signedIndexes: [],
      required: 1
    }
  ],
  notChangeable: [],
  ...over
});

/** The sentence the check refuses with, or null when the wallet may be asked. */
const refusal = (...given: Parameters<typeof committeeChangeRefusal>) => committeeChangeRefusal(...given)?.why ?? null;

describe("WHAT A SIGNER'S DEVICE CHECKS BEFORE ITS WALLET IS ASKED TO SIGN A COMMITTEE CHANGE", () => {
  it('asks only about contracts this person holds a seat on and has not signed yet', () => {
    /* RED WHEN: a contract already signed at this seat, or one this person holds no seat on, is sent to the wallet. */
    expect(contractsForMe(view(), k(1)).map((c) => c.address)).toEqual([COMPANY]);
    expect(contractsForMe(view(), k(3)).map((c) => c.address)).toEqual([VAULT, 'dd'.repeat(32)]);
  });

  it('REFUSES A COMMITTEE OTHER THAN THE ONE HOLDING THE ACCOUNT, A WALLET KEY ON NO CONTRACT BEHIND, AND NOTHING LEFT TO SIGN', () => {
    expect(refusal(view(), k(1), TARGET)).toBeNull();
    /* RED WHEN: the device takes the service's word for the committee to install. */
    expect(refusal(view({ to: { committee: [k(1), k(5)], threshold: 2 } }), k(1), TARGET)).toMatch(
      /other than the one holding the company's account on the chain.*No change is signed from here/
    );
    expect(refusal(view({ to: { committee: [k(1), k(2)], threshold: 1 } }), k(1), TARGET)).toMatch(
      /other than the one holding the company's account on the chain/
    );
    /* RED WHEN: a wallet key that holds no place on any contract behind is asked to sign. */
    expect(refusal(view(), k(7), TARGET)).toMatch(/you do not hold a seat on any contract that needs this change/);
    expect(refusal(view({ contracts: [] }), k(1), TARGET)).toMatch(/already held by its committee/);
    expect(refusal(view({ contracts: [view().contracts[1]!] }), k(1), TARGET)).toMatch(
      /you have signed the change on every contract you hold a seat on/
    );
    /* RED WHEN: a person who holds no seat on anything behind is told they have signed. */
    expect(refusal(view({ contracts: [view().contracts[2]!] }), k(1), TARGET)).toMatch(
      /you do not hold a seat on any contract that needs this change/
    );
    expect(refusal(view({ to: null, why: 'no committee yet' }), k(1), TARGET)).toBe('no committee yet');
  });

  it('A SIGNER JOINING OR LEAVING NEVER MOVES THE COMMITTEE A CHANGE IS JUDGED AGAINST', () => {
    /* A third signer is seated; a committee made from the signers would now be three keys. */
    const theSignersCommittee = { committee: [k(1), k(2), k(5)], threshold: 2 };
    /* RED WHEN: a committee built from the signers or the roster is the target: the change to it is signed. */
    expect(refusal(view({ to: theSignersCommittee }), k(1), TARGET)).toMatch(/never because a signer joined or left/);
    expect(refusal(view(), k(1), TARGET)).toBeNull();
  });

  it('WHILE THE SUPER ADMINS CHANGE, THE CHANGE IN PROGRESS IS THE ONLY TARGET', () => {
    const inProgress: CommitteeTarget = {
      account: { committee: [k(1)], threshold: 1 },
      inProgress: { committee: [k(1), k(2)], threshold: 2, contracts: [{ address: COMPANY, counter: 1n }] }
    };
    /* RED WHEN: the super admins' own change in progress is not a committee a change may install. */
    expect(refusal(view(), k(1), inProgress)).toBeNull();
    /* RED WHEN: a change back to the account's committee is signed while the super admins' change is in progress. */
    expect(refusal(view({ to: { committee: [k(1)], threshold: 1 } }), k(1), inProgress)).toMatch(
      /other than the one the super admins' change in progress installs/
    );
  });

  it('SEVERAL SUPER ADMINS AT A THRESHOLD OF ONE ARE SIGNED FOR; A KEY TWICE OR A THRESHOLD OUTSIDE THE KEYS IS NOT', () => {
    const severalAtOne: CommitteeTarget = { account: { committee: [k(1), k(2)], threshold: 1 }, inProgress: null };
    /* RED WHEN: the company's choice of several super admins at one is refused on this device. */
    expect(refusal(view({ to: { committee: [k(1), k(2)], threshold: 1 } }), k(1), severalAtOne)).toBeNull();
    for (const to of [
      { committee: [k(1), k(1)], threshold: 2 },
      { committee: [k(1), k(2)], threshold: 0 },
      { committee: [k(1), k(2)], threshold: 3 }
    ]) {
      const target: CommitteeTarget = { account: to, inProgress: null };
      /* RED WHEN: the one install rule is not asked before the wallet is. */
      expect(refusal(view({ to }), k(1), target)).toMatch(/^no change is signed from here: /);
    }
  });
});

describe('WHICH KIND OF REFUSAL IT IS, AS A CODE', () => {
  /* RED WHEN: either kind of nothing to sign loses its own code, a refusal is given that code, or the sentence or the thrown
   * error differs from what the check gives. */
  it('gives "nothing to sign" its own code, for both reasons there is nothing, and every other refusal the other', async () => {
    const cases: [CommitteeChangeView, { tag: string; value: string }, string | null][] = [
      [view({ contracts: [view().contracts[1]!] }), k(1), COMMITTEE_CHANGE_REFUSAL.nothingToSign],
      [view({ contracts: [view().contracts[2]!] }), k(1), COMMITTEE_CHANGE_REFUSAL.nothingToSign],
      [view({ to: { committee: [k(1), k(5)], threshold: 2 } }), k(1), COMMITTEE_CHANGE_REFUSAL.refused],
      [view(), k(7), COMMITTEE_CHANGE_REFUSAL.nothingToSign],
      [view({ contracts: [] }), k(1), COMMITTEE_CHANGE_REFUSAL.refused],
      [view({ to: { committee: [k(1), k(2)], threshold: 1 } }), k(1), COMMITTEE_CHANGE_REFUSAL.refused],
      [view({ to: null, why: 'no committee yet' }), k(1), COMMITTEE_CHANGE_REFUSAL.refused],
      [view(), k(1), null]
    ];
    for (const [v, mine, code] of cases) {
      const got = committeeChangeRefusal(v, mine, TARGET);
      expect(got?.code ?? null).toBe(code);
    }
    const thrown = await signCommitteeChangeOnDevice({
      view: async () => view({ contracts: [view().contracts[1]!] }),
      walletKey: async () => k(1),
      target: async () => TARGET,
      askWallet: async () => {
        throw new Error('the wallet was asked');
      },
      send: async () => ({ results: [] })
    }).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(NothingToSign);
    expect(thrown).toMatchObject({ code: COMMITTEE_CHANGE_REFUSAL.nothingToSign });
  });
});

describe('THE FLOW', () => {
  const doors = (over: Partial<CommitteeChangeDoors> = {}, log: unknown[] = []): CommitteeChangeDoors => ({
    view: async () => view(),
    walletKey: async () => k(1),
    target: async () => TARGET,
    askWallet: async (ask) => {
      log.push(ask);
      return {
        signer: k(1),
        signatures: ask.contracts.map((c) => ({ address: c.address, counter: c.counter, seat: 0, signature: k(0xee) }))
      };
    },
    send: async (body) => {
      log.push(body);
      return { results: [{ address: COMPANY, state: 'kept', have: 1, required: 1 }] };
    },
    ...over
  });

  it("asks the wallet for the change to the account's committee on this person's contracts, and hands on only what it signed", async () => {
    const log: unknown[] = [];
    const kept = await signCommitteeChangeOnDevice(doors({}, log));
    /* RED WHEN: how many have signed is not handed back, so nobody knows the change can be sent. */
    expect(kept.results).toEqual([{ address: COMPANY, state: 'kept', have: 1, required: 1 }]);
    expect(log[0]).toEqual({
      company: LABEL,
      account: COMPANY,
      to: { committee: [k(1), k(2)], threshold: 2 },
      contracts: [{ contract: 'account', address: COMPANY, counter: '1', now: { committee: [k(1)], threshold: 1 } }]
    });
    /* RED WHEN: a signature is handed on by anything but its place on the committee. */
    expect(log[1]).toEqual({
      to: { committee: [k(1), k(2)], threshold: 2 },
      signatures: [{ address: COMPANY, counter: '1', index: 0, signature: k(0xee) }]
    });
    /* RED WHEN: signing asks anything of the service but to keep the signatures: a wallet sends the change. */
    expect(log).toHaveLength(2);
  });

  it('NOTHING TO SIGN IS SAID AS THAT, NOT AS A FAILURE, AND THE WALLET IS NOT ASKED', async () => {
    const log: unknown[] = [];
    const e = await signCommitteeChangeOnDevice(
      doors({ view: async () => view({ contracts: [view().contracts[2]!] }) }, log)
    ).catch((x) => x);
    expect(e).toBeInstanceOf(NothingToSign);
    expect(log).toEqual([]);
  });

  it('ASKS NOTHING OF THE WALLET WHEN THE CHECK REFUSES, AND HANDS ON NOTHING SIGNED BY ANOTHER KEY', async () => {
    const log: unknown[] = [];
    await expect(
      signCommitteeChangeOnDevice(
        doors({ view: async () => view({ to: { committee: [k(1), k(5)], threshold: 2 } }) }, log)
      )
    ).rejects.toThrow(/other than the one holding the company's account on the chain/);
    expect(log).toEqual([]);
    /* RED WHEN: signatures from a key other than the one this wallet gives for the company are passed on. */
    await expect(
      signCommitteeChangeOnDevice(
        doors(
          {
            askWallet: async () => ({
              signer: k(2),
              signatures: [{ address: COMPANY, counter: '1', seat: 0, signature: k(0xee) }]
            })
          },
          log
        )
      )
    ).rejects.toThrow(/signed with a key other than/);
    expect(log).toEqual([]);
  });
});

describe("A SUPER ADMIN IS A KEY ON THE ACCOUNT'S COMMITTEE, AND NOTHING OF THE SIGNERS IS READ", () => {
  const flow = (over: Partial<CommitteeChangeDoors>, log: unknown[], read: string[]): CommitteeChangeDoors => ({
    view: async () => {
      read.push('view');
      return view();
    },
    walletKey: async () => {
      read.push('wallet key');
      return k(2);
    },
    target: async () => {
      read.push('the chain');
      return TARGET;
    },
    askWallet: async (ask) => {
      log.push(ask);
      return {
        signer: k(2),
        signatures: ask.contracts.map((c) => ({ address: c.address, counter: c.counter, seat: 1, signature: k(0xee) }))
      };
    },
    send: async (body) => {
      log.push(body);
      return { results: [] };
    },
    ...over
  });

  it('a super admin with no seat and no roster entry signs the change on their own device', async () => {
    /* Key 2 is on the account's committee and holds the account behind; nobody seated it and no roster names it. */
    const behind = view({ contracts: [{ ...view().contracts[0]!, now: { committee: [k(1), k(2)], threshold: 2 } }] });
    const log: unknown[] = [];
    const read: string[] = [];
    /* RED WHEN: the roster is read on the way to the wallet, or a roster entry carrying the wallet key is required. */
    await signCommitteeChangeOnDevice(
      flow(
        {
          view: async () => {
            read.push('view');
            return behind;
          }
        },
        log,
        read
      )
    );
    expect(read).toEqual(['view', 'wallet key', 'the chain']);
    expect(log[0]).toEqual({
      company: LABEL,
      account: COMPANY,
      to: { committee: [k(1), k(2)], threshold: 2 },
      contracts: [
        { contract: 'account', address: COMPANY, counter: '1', now: { committee: [k(1), k(2)], threshold: 2 } }
      ]
    });
    expect(log).toHaveLength(2);
  });

  it('a key the account no longer lists still signs forward the vaults it holds, and only those', async () => {
    /* Key 3 still holds two vaults, and the chain says the super admins are keys 1 and 2. */
    expect(contractsForMe(view(), k(3))).toHaveLength(2);
    /* RED WHEN: standing to sign a vault's change is read from the account's committee rather than the vault's own. */
    expect(refusal(view(), k(3), TARGET)).toBeNull();
    const log: unknown[] = [];
    await signCommitteeChangeOnDevice(
      flow(
        {
          walletKey: async () => k(3),
          askWallet: async (ask) => {
            log.push(ask);
            return {
              signer: k(3),
              signatures: ask.contracts.map((c) => ({
                address: c.address,
                counter: c.counter,
                seat: 0,
                signature: k(0xee)
              }))
            };
          }
        },
        log,
        []
      )
    );
    expect(log[0]).toMatchObject({ contracts: [{ address: VAULT }, { address: 'dd'.repeat(32) }] });
  });
});
