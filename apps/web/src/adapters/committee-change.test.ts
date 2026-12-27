// @vitest-environment jsdom
import { type Hex, newSigningKeypair } from 'vaults-core/core/crypto.js';
import { signVaultKeys } from 'vaults-core/core/vault-keys.js';
import type * as CommitteeChangeOnDeviceModule from 'vaults-web-shared/committee-change-on-device.js';
import type * as KeyringModule from 'vaults-web-shared/keyring.js';
import type * as ServiceTransportModule from 'vaults-web-shared/service-transport.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import type * as WalletAsksModule from 'vaults-web-shared/wallet-asks.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* The change of who holds the contracts, through its adapters: the keyring, the service and the wallet's act are stood in for;
 * the shared code's own checks run as they are. */
const K = (n: number) => ({ tag: 'schnorr', value: n.toString(16).padStart(2, '0').repeat(32) });
const SIGNER = newSigningKeypair();
const kr = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body: unknown }[],
  answers: {} as Record<string, unknown>,
  keys: { signerId: 's1', signingSecret: 'aa'.repeat(32), wrappingSecret: 'bb', blinding: 'cc' } as Record<
    string,
    string
  > | null,
  roster: null as unknown,
  walletKey: null as unknown,
  signed: null as unknown,
  opened: 0,
  user: 'u1',
  /** What the wallet was asked to send, and how that action ended. */
  sends: [] as unknown[],
  ended: null as unknown,
  /** When set, what the shared check answers, in place of its own answer. */
  check: undefined as undefined | null | { code: string; why: string },
  /** When set, why folding the open offers into the roster fails, as the service's refusal of an unbelieved seat would. */
  foldFails: null as string | null,
  /** The account's committee and threshold as this person's wallet reads them off the chain. */
  chainCommittee: null as { tag: string; value: string }[] | null,
  chainThreshold: 1
}));
vi.mock('vaults-web-shared/committee-change-on-device.js', async (real) => {
  const shared = await real<typeof CommitteeChangeOnDeviceModule>();
  return {
    ...shared,
    committeeChangeRefusal: (...a: Parameters<typeof shared.committeeChangeRefusal>) =>
      kr.check === undefined ? shared.committeeChangeRefusal(...a) : kr.check
  };
});
vi.mock('vaults-web-shared/super-admin-ask.js', () => ({
  changeSuperAdminsInTheWallet: async (company: unknown, _origin: string, asked: unknown) => {
    kr.sends.push({ company, asked });
    if (kr.ended instanceof Error) throw kr.ended;
    return kr.ended;
  }
}));
vi.mock('vaults-web-shared/keyring.js', async (real) => ({
  ...(await real<typeof KeyringModule>()),
  currentUser: () => ({ id: kr.user }),
  forgetLocally: () => undefined,
  resumeSession: async () => null,
  canOpenCompanies: () => kr.opened > 0,
  openKeysWithWallet: async () => {
    kr.opened += 1;
  },
  reopenSavedKeys: async () => undefined,
  keysFor: () => kr.keys,
  pendingSeatsFor: () => [],
  viewingKeyFor: () => 'vk',
  companyKeysForVaults: async () => ({
    companyKey: '11'.repeat(32),
    committeeKey: kr.walletKey,
    company: 'co_' + 'a1'.repeat(32),
    account: 'a0'.repeat(32)
  })
}));
vi.mock('vaults-web-shared/wallet-asks.js', async (real) => ({
  ...(await real<typeof WalletAsksModule>()),
  signCommitteeChangeFromTheWallet: async () => kr.signed,
  holdersFromTheWallet: async () => ({
    holders: {
      committee: kr.chainCommittee ?? [K(1)],
      threshold: kr.chainThreshold,
      seats: [],
      approvals: 1,
      adoptedVaults: [],
      vaultThresholds: [],
      policyBar: null
    }
  })
}));
vi.mock('vaults-web-shared/service-transport.js', async (real) =>
  (await import('./service-in-memory.test-support.js')).withTheView({
    ...(await real<typeof ServiceTransportModule>()),
    api: async (path: string, opts?: RequestInit) => {
      kr.calls.push({
        path,
        method: String(opts?.method ?? 'GET'),
        body: opts?.body === undefined ? undefined : JSON.parse(String(opts.body))
      });
      if (!(path in kr.answers)) throw new Error(`no answer for ${path}`);
      /* A list is answered one item a request, the last kept for every request after. */
      const a = kr.answers[path];
      if (a instanceof Error) throw a;
      return Array.isArray(a) ? (a.length > 1 ? a.shift() : a[0]) : a;
    }
  })
);
/* Offering and folding vault keys are their own tests' (`vault-keys-are-offered-and-folded.test.ts`); here each is written down, so a test can see that signing the change never calls either. */
vi.mock('vaults-web-shared/roster-filed-here.js', () => ({
  offerVaultKeysHere: async (id: string, keys: unknown) => {
    kr.calls.push({ path: `offer ${id}`, method: 'PUT', body: keys });
  },
  foldOffersHere: async (d: { accountId: string }) => {
    kr.calls.push({ path: `fold ${d.accountId}`, method: 'FOLD', body: undefined });
    if (kr.foldFails !== null) throw new Error(kr.foldFails);
    return { folded: [], refused: [] };
  }
}));

/** A roster naming signer `s1` with committee key `mine`, and the company's committee as the keys given. */
const rosterWith = (mine: { tag: string; value: string }) => ({
  id: 'c1',
  signers: [
    {
      id: 's1',
      userId: 'u1',
      name: 'Priya',
      status: 'active',
      signingPublicKey: SIGNER.publicKey,
      leafCommitment: '5a'.repeat(32),
      vaultKeys: signVaultKeys('c1', 's1', { committeeKey: mine, recordsKey: K(0x40).value as Hex }, SIGNER.secret)
    }
  ],
  notBelieved: [] as string[]
});

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_WALLET_ORIGIN', 'http://wallet.localhost:5180');
  const acts = await import('./committee-change.js');
  /* The company's view as the page opens it, over this test's service: what a change is signed through. */
  const { aViewOf } = await import('./page-view.test-support.js');
  return { acts, state: await import('./handover-state.js'), view: aViewOf('c1'), opened: () => aViewOf('c1') };
}

/* The company's record as the service keeps it: its label and its account on the chain. */
const THE_COMPANY = { id: 'c1', companyLabel: `co_${'a1'.repeat(32)}`, contractAddress: 'a0'.repeat(32) };

const AUTHORITY = (over: Record<string, unknown> = {}) => ({
  company: { address: 'a', label: null },
  committee: { committee: [K(1)], threshold: 1 },
  why: null,
  contracts: [
    {
      contract: 'account',
      address: 'a',
      read: 'read',
      seats: [],
      threshold: 1,
      changes: '0',
      shape: 'one-key',
      heldByTheCompany: false
    }
  ],
  change: { possible: false, why: 'x' },
  ...over
});

beforeEach(() => {
  kr.chainCommittee = null;
  kr.chainThreshold = 1;
  kr.foldFails = null;
  kr.check = undefined;
  kr.user = 'u1';
  kr.calls = [];
  kr.answers = {};
  kr.keys = { signerId: 's1', signingSecret: 'aa'.repeat(32), wrappingSecret: 'bb', blinding: 'cc' };
  kr.opened = 0;
  kr.walletKey = K(1);
  kr.roster = null;
  kr.signed = null;
  kr.sends = [];
  kr.ended = { of: 'done', steps: 1, outcome: { state: 'changed', changed: 1, left: 0, notHeld: 0 } };
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("where a company stands, from the shape of the service's answer", () => {
  /* RED WHEN: a state is read wrongly from the answer: a company held taken for one not held, a change owed missed, or any state decided by the signers. */
  it('reads each state from the answer alone, and reads nothing of the signers', async () => {
    const { state } = await load();
    const f = state.handoverFrom;
    const account = (o: Record<string, unknown>) => [{ ...AUTHORITY().contracts[0], ...o }];
    expect(f(standIn(AUTHORITY({ company: null })), null)).toEqual({ of: 'not-on-chain' });
    expect(f(standIn(AUTHORITY({ contracts: account({ heldByTheCompany: true }) })), null)).toEqual({ of: 'held' });
    expect(
      f(standIn(AUTHORITY({ change: { possible: true }, contracts: account({ changes: '1', shape: 'committee' }) })), {
        contracts: [{ signedIndexes: [0], required: 2 }]
      })
    ).toEqual({ of: 'change-owed', signed: [{ have: 1, required: 2 }] });
    expect(f(standIn(AUTHORITY({ contracts: account({ read: 'unreadable' }) })), null)).toEqual({ of: 'unreadable' });
    expect(f(standIn(AUTHORITY({ contracts: account({ changes: '2', shape: 'committee' }) })), null)).toEqual({
      of: 'held-by-other-keys'
    });
    /* An account no committee holds - the service's temporary key, say - is held by other keys, whatever the signers are. */
    expect(f(standIn(AUTHORITY({ committee: null })), null)).toEqual({ of: 'held-by-other-keys' });
    /* RED WHEN: the signers' count, threshold or a warning made from them changes the state. */
    const signersAside = { company: { address: 'a', threshold: 1, signerCount: 3 }, everySignerNeeded: 'x' };
    expect(f(standIn(AUTHORITY({ ...signersAside, contracts: account({ heldByTheCompany: true }) })), null)).toEqual({
      of: 'held'
    });
    expect(f(standIn(AUTHORITY(signersAside)), null)).toEqual({ of: 'held-by-other-keys' });
  });

  /* RED WHEN: a failure to read is said as another kind of failure, or one that is the person's (signed out, somebody else
   * signed in) is said as the company's state. */
  it('says each failure to read as what it is', async () => {
    const { state, opened } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    const { AnotherPersonError, AuthError } = await import('vaults-web-shared/service-transport.js');
    const { ServiceNotReached } = await import('vaults-web-shared/hand-over.js');
    const cases: [unknown, string][] = [
      [new TypeError('fetch failed'), 'unreachable'],
      [new ServiceNotReached("the company's service could not be reached (no answer)", false), 'unreachable'],
      [new Error('the chain could not be read'), 'unreadable'],
      [new AuthError('not signed in'), 'not-signed-in'],
      [new AnotherPersonError('someone else'), 'another-person'],
      [{ company: { threshold: 1, signerCount: 1 }, change: null }, 'unreadable'],
      [null, 'unreadable']
    ];
    for (const [answer, of] of cases) {
      kr.answers['/api/accounts/c1/authority'] = answer;
      expect(await state.readHandover('u1', opened()), String(answer)).toEqual({ of });
    }
    delete kr.answers['/api/accounts/c1/authority'];
    kr.user = 'somebody else';
    expect(await state.readHandover('u1', opened())).toEqual({ of: 'not-signed-in' });
  });

  /*
   * RED WHEN: the authority and the change are read past the opening's view, or an opening an action has ended is read
   * through (it reads nothing more) rather than a view opened for the read alone.
   */
  it("reads through the opening's view, and through a view of its own once the opening has ended", async () => {
    const { state, view, opened } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/authority'] = AUTHORITY({ change: { possible: true } });
    kr.answers['/api/accounts/c1/committee-change'] = { contracts: [{ signedIndexes: [0], required: 2 }] };
    const owed = { of: 'change-owed', signed: [{ have: 1, required: 2 }] };
    expect(await state.readHandover('u1', view)).toEqual(owed);
    expect([view.counts()['authority'], view.counts()['committeeChange']]).toEqual([1, 1]);
    const ended = opened();
    ended.end('an action ran');
    expect(await state.readHandover('u1', ended)).toEqual(owed);
    expect(ended.counts()['authority'] ?? 0).toBe(0);
  });
});

describe('what the committee change offers', () => {
  /* RED WHEN: a press hands the company's account over again - no target for one exists, and any member could name their own key - or this adapter offers anything but signing the change. */
  it("offers no press that hands the company's account over, and gives no vault keys", async () => {
    const { acts } = await load();
    expect(Object.keys(acts).sort()).toEqual(['signChange']);
  });
});

describe('signing a change', () => {
  const OWED = {
    company: 'a0'.repeat(32),
    label: 'co_' + 'a1'.repeat(32),
    to: { committee: [K(1)], threshold: 1 },
    why: null,
    notChangeable: [],
    contracts: [
      {
        contract: 'vault',
        address: 'b0'.repeat(32),
        counter: '3',
        now: { committee: [K(1), K(9)], threshold: 2 },
        signedIndexes: [] as number[],
        required: 2
      }
    ]
  };

  /* RED WHEN: a change this person has already signed is asked of their account again, or said as a failure rather than nothing to sign. */
  it('says there is nothing to sign, and asks the account nothing, when this person has signed', async () => {
    const { acts, view } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = {
      ...OWED,
      contracts: [{ ...OWED.contracts[0], signedIndexes: [0] }]
    };
    kr.roster = rosterWith(K(1));
    expect(await acts.signChange('u1', view)).toEqual({ of: 'refused', why: 'nothing-to-sign' });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  /* RED WHEN: "nothing to sign" is told from a refusal by the check's sentence rather than its code. */
  it("reads the check's code, never its sentence", async () => {
    const { acts, view } = await load();
    const { COMMITTEE_CHANGE_REFUSAL, nothingForMe } = await import('vaults-web-shared/committee-change-on-device.js');
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.roster = rosterWith(K(1));
    const signed = standIn<Parameters<typeof nothingForMe>[0]>({
      ...OWED,
      contracts: [{ ...OWED.contracts[0]!, contract: 'vault', signedIndexes: [0] }]
    });
    kr.check = { code: COMMITTEE_CHANGE_REFUSAL.nothingToSign, why: 'words no sentence of the check has ever been' };
    expect(await acts.signChange('u1', view)).toEqual({ of: 'refused', why: 'nothing-to-sign' });
    kr.check = { code: COMMITTEE_CHANGE_REFUSAL.refused, why: nothingForMe(signed, K(1)) };
    expect(await acts.signChange('u1', view)).toEqual({ of: 'refused', why: 'committee-disagrees' });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  const VAULT_BEHIND = OWED.contracts[0]!.address;
  const NAMED = {
    company: { accountId: 'c1', label: THE_COMPANY.companyLabel, account: THE_COMPANY.contractAddress },
    asked: { asSuperAdmin: false }
  };
  const signedWith = (have: number) => {
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = {
      results: [{ address: VAULT_BEHIND, state: 'kept', have, required: 2 }]
    };
    kr.roster = rosterWith(K(1));
    kr.signed = { signer: K(1), signatures: [{ address: VAULT_BEHIND, counter: '3', seat: 0, signature: K(7) }] };
  };

  it("has this person's own wallet send the change once the signatures kept are enough, and our service send none", async () => {
    const { acts, view } = await load();
    signedWith(2);
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: 'changed' });
    /* RED WHEN: the service is asked to send, or the wallet is not told which company, by its label and account. */
    expect(kr.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/api/accounts/c1/committee-change/signatures'
    ]);
    expect(kr.sends).toEqual([NAMED]);
    /* RED WHEN: the change or the signatures pass by the opening's view, so no check runs before them. */
    expect([view.counts()['committeeChange'], view.counts()['write']]).toEqual([1, 1]);
  });

  it('asks the wallet to send nothing while more super admins must sign', async () => {
    const { acts, view } = await load();
    signedWith(1);
    /* RED WHEN: a wallet is opened to send a change short of signatures. */
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    expect(kr.sends).toEqual([]);
  });

  it('a change signed enough whose sending stopped is sent by the next press, with nothing signed again', async () => {
    const { acts, view } = await load();
    signedWith(2);
    kr.answers['/api/accounts/c1/committee-change'] = {
      ...OWED,
      contracts: [{ ...OWED.contracts[0]!, signedIndexes: [0, 1] }]
    };
    /* RED WHEN: a person who signed already is told there is nothing to do, and the change is never sent. */
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: 'changed' });
    expect([kr.sends, kr.calls.filter((c) => c.method === 'POST')]).toEqual([[NAMED], []]);
  });

  it('says where sending got to by its name, and never that a change that may still land failed', async () => {
    const stopped = (over: object) => ({
      of: 'stopped',
      step: 1,
      steps: 1,
      unconfirmed: 0,
      why: 'refused',
      ...over
    });
    const cases: [unknown, string][] = [
      [{ of: 'done', steps: 1, outcome: { state: 'others-hold' } }, 'others-hold'],
      [{ of: 'done', steps: 1, outcome: { state: 'left' } }, 'left'],
      [{ of: 'done', steps: 1 }, 'not-finished'],
      [stopped({ code: 'not-sent' }), 'not-sent'],
      [stopped({ code: 'may-be-sent' }), 'may-be-sent'],
      [stopped({ unconfirmed: 1 }), 'may-be-sent'],
      [stopped({ code: 'a word this page does not know' }), 'not-finished'],
      [new Error('the window closed'), 'not-finished']
    ];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const [ended, went] of cases) {
      const { acts, view } = await load();
      signedWith(2);
      kr.ended = ended;
      /* RED WHEN: a stop loses its name, or an ending nobody knows is said as done or as failed. */
      expect(await acts.signChange('u1', view), went).toEqual({ of: 'done', went });
    }
  });

  /* RED WHEN: a change is signed and sent when the key this person's wallet gives holds no place on any contract behind, or the signatures the account gave are not what is sent. */
  it("sends the account's signatures, and nothing when the wallet's key holds no place on any contract behind", async () => {
    const { acts, view } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = { results: [] };
    kr.roster = rosterWith(K(1));
    kr.signed = { signer: K(1), signatures: [{ address: 'a', counter: '3', seat: 0, signature: K(7) }] };
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([
      {
        path: '/api/accounts/c1/committee-change/signatures',
        method: 'POST',
        body: { to: OWED.to, signatures: [{ address: 'a', counter: '3', index: 0, signature: K(7) }] }
      }
    ]);
    kr.calls = [];
    kr.walletKey = K(2);
    expect(await acts.signChange('u1', view)).toEqual({ of: 'refused', why: 'nothing-to-sign' });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  /* RED WHEN: the change reads this person's roster entry, their seat or their keys for the company: a super admin with none cannot sign. */
  it('a super admin with no seat, no roster entry and no keys for the company on this device signs the change', async () => {
    const { acts, view } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = { results: [] };
    kr.keys = null;
    kr.roster = null;
    kr.signed = { signer: K(1), signatures: [{ address: 'a', counter: '3', seat: 0, signature: K(7) }] };
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([
      {
        path: '/api/accounts/c1/committee-change/signatures',
        method: 'POST',
        body: { to: OWED.to, signatures: [{ address: 'a', counter: '3', index: 0, signature: K(7) }] }
      }
    ]);
  });

  /* RED WHEN: the signers' open vault-key offers are folded on the way to the change, so one the fold cannot take stops the super admins signing. */
  it("a signer's vault-key offer the fold cannot take does not stop the super admins signing", async () => {
    const { acts, view } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = { results: [] };
    kr.roster = rosterWith(K(1));
    kr.signed = { signer: K(1), signatures: [{ address: 'a', counter: '3', seat: 0, signature: K(7) }] };
    kr.foldFails = 'the offer did not verify';
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    expect(kr.calls.some((c) => c.method === 'FOLD')).toBe(false);
    expect(kr.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
      '/api/accounts/c1/committee-change/signatures'
    ]);
  });

  /* RED WHEN: the committee a change installs is judged against anything but the one holding the account on the chain, as the wallet reads it: a threshold on the company's record or the roster is never read. */
  it("a change on the chain since the screen read the company stops the signing, ends the screen's read, and sends nothing", async () => {
    const { acts, view } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = { results: [] };
    kr.signed = { signer: K(1), signatures: [{ address: 'a', counter: '3', seat: 0, signature: K(7) }] };
    kr.roster = rosterWith(K(1));
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    kr.calls = [];
    kr.chainCommittee = [K(1), K(2)];
    const again = await acts.signChange('u1', view);
    /* RED WHEN: a signing pressed on a screen whose read of who holds the company is out of date goes ahead on that read. */
    expect(again.of).toBe('refused');
    expect(view.ended).not.toBeNull();
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it("holds the change to the committee holding the account on the chain, as this person's wallet reads it, and to nothing on the company's record", async () => {
    const { acts, view, opened } = await load();
    kr.answers['/api/accounts/c1'] = THE_COMPANY;
    kr.answers['/api/accounts/c1/committee-change'] = OWED;
    kr.answers['/api/accounts/c1/committee-change/signatures'] = { results: [] };
    kr.signed = { signer: K(1), signatures: [{ address: 'a', counter: '3', seat: 0, signature: K(7) }] };
    /* The company's record still says 5 from before a change carried out on the chain; the chain says 1. */
    kr.roster = { ...rosterWith(K(1)), policy: { threshold: 5 } };
    expect(await acts.signChange('u1', view)).toEqual({ of: 'done', went: null });
    /* And a service naming another committee than the chain's is refused, whatever the record says. */
    kr.calls = [];
    kr.roster = { ...rosterWith(K(1)), policy: { threshold: 1 } };
    kr.chainCommittee = [K(1), K(2)];
    kr.chainThreshold = 2;
    /* Each signing after the chain changed is pressed on a screen opened since, so it reads the chain as it is now. */
    expect(await acts.signChange('u1', opened())).toEqual({ of: 'refused', why: 'committee-disagrees' });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
    /* RED WHEN: the threshold is taken from anywhere but the chain: the chain holds the service's one key at two. */
    kr.calls = [];
    kr.chainCommittee = [K(1)];
    kr.chainThreshold = 2;
    expect(await acts.signChange('u1', opened())).toEqual({ of: 'refused', why: 'committee-disagrees' });
    expect(kr.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });
});
