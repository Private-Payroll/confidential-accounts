/**
 * ONE CHANGE OF THE SUPER ADMINS, FROM A SUPER ADMIN'S DEVICE TO EVERY CONTRACT OF THE COMPANY.
 * Real device, wallets, routes and ledger bytes; only the chain and its indexer are doubled, and neither can read a signer, seat or directory.
 */

import * as L from '@midnightntwrk/ledger-v9';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import { type ChainRead, committeeJoinFor, committeeSignaturesFor } from 'midnight-identity/profile/committee-sign';
import {
  type CommitteeRequest,
  parseAsk,
  REQUEST_SCHEMA,
  type SuperAdminChangeOnTheWire
} from 'midnight-identity/profile/request';
import type { Hex } from 'vaults-core/core/crypto.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import {
  SUPER_ADMIN_HEADER,
  superAdminHeaderFor,
  superAdminRequestBytes
} from 'vaults-core/midnight/super-admin-request.js';
import { companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { type AccountVaultsView, committeeReadsOf } from 'vaults-web-shared/committee-reads.js';
import {
  approveFromAFile,
  joinFromAFile,
  type ProposalFile,
  proposalFileRead,
  proposalFileText,
  raiseFromTheChain,
  type SuperAdminDoors
} from 'vaults-web-shared/governance-from-the-chain.js';
import { superAdminLedgerOf } from 'vaults-web-shared/super-admin-ledger.js';
import {
  keepApproval,
  keepJoin,
  keepRaisedChange,
  keptChangeFile,
  RaiserLeaves,
  type SuperAdminService
} from 'vaults-web-shared/super-admins-on-the-service.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { type CompanyVaultDeps, companyVaultRoutes } from './company-vaults.js';
import { account } from './company-vaults.test-support.js';
import { companyCheck } from './readers-route.js';
import { committeeChangeWith } from './vault-chain.js';

type Key = L.SignatureVerifyingKey;
interface Held {
  committee: Key[];
  threshold: number;
  counter: bigint;
}

const LABEL = companyLabelFrom(`co_${'c1'.repeat(32)}`);
const ACCOUNT = 'a0'.repeat(32);
/** A vault the company holds at its old committee. */
const PAYROLL = 'b1'.repeat(32);
/** A vault already held by the committee the change installs. */
const RESERVE = 'b2'.repeat(32);
const COMPANY_ID = 'acc_1';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));

const person = () => identityFromWords(newWords().join(' '));
const alice = person();
const bob = person();
const carol = person();
const keyOf = (who: ReturnType<typeof person>): Key => {
  const k = committeeKeyFor(who, LABEL);
  return { tag: k.tag, value: k.value.toLowerCase() };
};
const A = keyOf(alice);
const B = keyOf(bob);
const C = keyOf(carol);
/** Carol joins; Alice and Bob stay; two of the three must sign. */
const TARGET = { committee: [A, B, C], threshold: 2 };
const sameHeld = (h: Held, to: { committee: Key[]; threshold: number }) =>
  h.threshold === to.threshold &&
  h.committee.length === to.committee.length &&
  h.committee.every((k, i) => k.tag === to.committee[i]!.tag && k.value === to.committee[i]!.value);

/** Every read of something a door does not offer, by door and name. A super admin's side reads no signer, seat or directory. */
let reached: string[] = [];
/** A member of a door this test does not offer: recorded as reached, and refused by name. */
const notOffered = (door: string, member: string): never => {
  reached.push(`${door}.${member}`);
  throw new Error(`${door} offers no ${member}`);
};

/** A door holding exactly what is listed in it; any other read is recorded and refused, so none passes unseen. */
function only<T extends object>(door: string, offered: T): T {
  return new Proxy(offered, {
    get(t, p, r) {
      if (typeof p === 'symbol' || p === 'then' || p === 'toJSON' || p in t) return Reflect.get(t, p, r);
      reached.push(`${door}.${p}`);
      throw new Error(`${door} offers no ${p}`);
    }
  });
}

/**
 * THE CHAIN AND ITS INDEXER: a transaction is checked as the ledger checks it, each update applied at its counter, and the indexer shows it one block later.
 * Only a replacement of who holds a contract is modelled; any other update is refused by name.
 */
function theChain() {
  const onChain = new Map<string, Held>([
    [ACCOUNT, { committee: [A, B], threshold: 2, counter: 3n }],
    [PAYROLL, { committee: [A, B], threshold: 2, counter: 1n }],
    [RESERVE, { committee: [A, B, C], threshold: 2, counter: 0n }]
  ]);
  const copy = (h: Held): Held => ({
    committee: h.committee.map((k) => ({ ...k })),
    threshold: h.threshold,
    counter: h.counter
  });
  let indexed = new Map([...onChain].map(([a, h]) => [a, copy(h)]));
  const vaults = [PAYROLL, RESERVE];
  const landed: { address: string; counter: bigint }[] = [];
  /** Updates included and charged for that applied nothing, because their counter was not the contract's. */
  const charged: { address: string; counter: bigint }[] = [];
  return {
    onChain,
    landed,
    charged,
    indexed: (address: string) => indexed.get(address),
    /** A block passes, and the indexer shows everything that landed. */
    block: () => {
      indexed = new Map([...onChain].map(([a, h]) => [a, copy(h)]));
    },
    vaults,
    take(tx: SubmittedTransaction): void {
      const refuse: (why: string) => never = (why) => {
        throw new NothingWasSent(`the chain refused it: ${why}`);
      };
      const updates = updatesIn(tx);
      if (updates.length === 0) refuse('it carries no maintenance update');
      for (const u of updates) {
        const held = onChain.get(u.address);
        if (held === undefined) refuse(`no contract at ${u.address}`);
        let last = -1;
        for (const [at, signature] of u.signatures) {
          const i = Number(at);
          if (i <= last) refuse(`the signatures' places are not strictly increasing (${last} then ${i})`);
          last = i;
          const key = held!.committee[i];
          if (key === undefined) refuse(`no place ${i} on the committee holding it`);
          if (!L.verifySignature(key, u.dataToSign, signature)) refuse(`the signature at place ${i} does not verify`);
        }
        if (u.signatures.length < held!.threshold) refuse(`${u.signatures.length} of ${held!.threshold} signatures`);
      }
      for (const u of updates) {
        const held = onChain.get(u.address)!;
        if (u.counter !== held.counter) {
          charged.push({ address: u.address, counter: u.counter });
          continue;
        }
        const to = u.installs[u.installs.length - 1]!;
        if (to.counter !== held.counter + 1n) {
          charged.push({ address: u.address, counter: u.counter });
          continue;
        }
        onChain.set(u.address, {
          committee: to.committee.map((k) => ({ tag: k.tag, value: k.value.toLowerCase() })),
          threshold: to.threshold,
          counter: held.counter + 1n
        });
        landed.push({ address: u.address, counter: held.counter });
      }
    }
  };
}
type Chain = ReturnType<typeof theChain>;

/** Every maintenance update a transaction carries, with the bytes its signatures are over; any other action is refused by name. */
function updatesIn(tx: SubmittedTransaction) {
  if (tx.intents === undefined) {
    throw new NothingWasSent('the chain refused it: it carries no intent');
  }
  return [...tx.intents.values()].flatMap((intent) =>
    intent.actions.map((action) => {
      if (!(action instanceof L.MaintenanceUpdate)) {
        throw new NothingWasSent('the chain refused it: this chain takes maintenance updates only');
      }
      const installs = action.updates.map((x) => {
        if (!(x instanceof L.ReplaceAuthority))
          throw new NothingWasSent(
            'the chain refused it: this chain applies a replacement of who holds a contract only'
          );
        return {
          committee: x.authority.committee.map((k) => ({ tag: k.tag, value: k.value })),
          threshold: x.authority.threshold,
          counter: x.authority.counter
        };
      });
      if (installs.length === 0) throw new NothingWasSent('the chain refused it: an update that changes nothing');
      return {
        address: action.address.toLowerCase(),
        counter: action.counter,
        signatures: action.signatures,
        dataToSign: action.dataToSign,
        installs
      };
    })
  );
}

/** A contract's state as the indexer serves it: who holds it, and, for the account, the vaults it lists - and nothing of its signers. */
const stateAt = (chain: Chain, address: string) => {
  const h = chain.indexed(address);
  if (h === undefined) return null;
  const data =
    address === ACCOUNT
      ? only('the account as a super admin reads it', {
          vaults: chain.vaults.map(bytes),
          retiredAt: [] as [Uint8Array, bigint][]
        })
      : only('a vault as a super admin reads it', {});
  return {
    maintenanceAuthority: { committee: h.committee.map((k) => ({ ...k })), threshold: h.threshold, counter: h.counter },
    data
  };
};

/** The chain as a person's own wallet reads it at its indexer: every vault pinned to the company's account. */
const walletReads = (chain: Chain): ChainRead =>
  new Map(
    [ACCOUNT, PAYROLL, RESERVE].map((address) => {
      const h = chain.indexed(address)!;
      return [
        address,
        {
          of: 'read' as const,
          committee: h.committee,
          threshold: h.threshold,
          counter: h.counter,
          pinnedTo: address === ACCOUNT ? null : ACCOUNT,
          ...(address === ACCOUNT ? { vaults: chain.vaults } : {})
        }
      ];
    })
  );

const askOf = (fields: Record<string, unknown>): CommitteeRequest => {
  const asked = parseAsk(
    {
      schema: REQUEST_SCHEMA,
      kind: 'committee',
      requester: { name: 'payroll', rdns: 'example.payroll' },
      purpose: 'Change the super admins.',
      nonce: 'n',
      expiresAt: Date.now() + 60_000,
      ...fields
    },
    'https://pay.example',
    Date.now()
  );
  if (asked.kind !== 'committee' || asked.press === 'request') throw new Error('the ask was not a committee request');
  return asked;
};

/** A person's own wallet: its key for the company, its one press over every contract's update, and a joining key's own signature. */
const walletOf = (chain: Chain, who: ReturnType<typeof person>): SuperAdminDoors['wallet'] =>
  only('the wallet', {
    key: async () => keyOf(who),
    signUpdates: async (ask: Parameters<SuperAdminDoors['wallet']['signUpdates']>[0]) => {
      const request = askOf({
        company: ask.company,
        account: ask.account,
        change: ask.change,
        salt: ask.salt,
        changeBytes: hex(ask.bytes),
        joined: ask.joined,
        contracts: ask.contracts
      });
      const signed = committeeSignaturesFor(L, who, request, walletReads(chain), Date.now());
      return { signer: signed.signer as Key, signatures: signed.signatures };
    },
    signJoin: async (ask: Parameters<SuperAdminDoors['wallet']['signJoin']>[0]) => {
      const request = askOf({
        company: ask.company,
        account: ask.account,
        change: ask.change,
        salt: ask.salt,
        changeBytes: hex(ask.bytes),
        joining: true
      });
      const signed = committeeJoinFor(L, who, request, walletReads(chain), Date.now());
      return { signer: signed.signer as Key, signature: signed.signature };
    }
  });

let server: ReturnType<express.Express['listen']>;
/** While set, the service's chain reads go in pairs: each waits for another, so two requests read everything before either writes. */
let pairUp = false;
let waiting: (() => void) | null = null;
const meet = (): Promise<void> =>
  new Promise<void>((resolve) => {
    if (waiting === null) {
      waiting = resolve;
      return;
    }
    const other = waiting;
    waiting = null;
    other();
    resolve();
  });
let base = '';
let chain: Chain;
/** Every update a device asked the service to send, and whether the account read current at the indexer when it asked. */
let asked: { address: string; accountReadCurrent: boolean }[] = [];

/* A request names its person; one that names none is the company's member's, signed in with no super admin header. */
const call = async (
  path: string,
  method: 'GET' | 'POST',
  body?: unknown,
  headers: Record<string, string> = { 'x-test-person': 'member' }
) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const json: unknown = await res.json();
  const answer: Record<string, unknown> = typeof json === 'object' && json !== null ? { ...json } : {};
  if (!res.ok) throw new Error(String(answer.error));
  return answer;
};

const keyShape = z.object({ tag: z.string(), value: z.string() });
const changeShape = z.looseObject({
  kind: z.literal('super-admins'),
  from: z.object({ committee: z.array(keyShape), threshold: z.number() }),
  committee: z.array(keyShape),
  threshold: z.number(),
  contracts: z.array(z.object({ contract: z.enum(['account', 'vault']), address: z.string(), counter: z.string() }))
});
const signedKeyShape = z.looseObject({ key: keyShape, signature: z.string() });
const keptChangeShape = z.looseObject({
  chainId: z.string(),
  company: z.string(),
  salt: z.string(),
  change: changeShape,
  raisedBy: signedKeyShape,
  joined: z.array(signedKeyShape)
});
const signatureShape = z.looseObject({
  address: z.string(),
  counter: z.string(),
  index: z.number(),
  signature: keyShape
});
/** The change a file or the service names, read whole; anything else is refused. */
const changeOf = (named: unknown): SuperAdminChangeOnTheWire => changeShape.parse(named);

/** Whether the account reads, at the indexer, the committee the change installs past the counter it was raised at. */
const accountReadsCurrent = (raisedAt: bigint) => {
  const h = chain.indexed(ACCOUNT)!;
  return sameHeld(h, TARGET) && h.counter > raisedAt;
};

/** The company's service, as a device reaches it: its send and its signatures handed back, over its own routes. */
const serviceDoor = (raisedAt: () => bigint): NonNullable<SuperAdminDoors['service']> =>
  only('the service', {
    send: async (update: Parameters<NonNullable<SuperAdminDoors['service']>['send']>[0]) => {
      asked.push({ address: update.address, accountReadCurrent: accountReadsCurrent(raisedAt()) });
      return call(`/api/accounts/${COMPANY_ID}/committee-change/send`, 'POST', update);
    },
    collected: async () =>
      z
        .array(signatureShape)
        .parse((await call(`/api/accounts/${COMPANY_ID}/committee-change/signatures`, 'GET')).signatures)
  });

/** A super admin's device: their wallet, the chain at their wallet's indexer, the service. No seat, no records, no directory. */
const deviceOf = (who: ReturnType<typeof person>, raisedAt: () => bigint): SuperAdminDoors =>
  only("a super admin's device", {
    chain: committeeReadsOf(
      only('the readers', {
        runtimeState: {
          deserialize: (b: Uint8Array) => {
            const state = stateAt(chain, hex(b));
            if (state === null) throw new Error('the indexer holds no contract at that address');
            return state;
          }
        },
        accountLedger: (data: AccountVaultsView) => data
      }),
      only('the indexer', {
        contractState: async (address: string) =>
          chain.indexed(address) === undefined ? null : { serialize: () => bytes(address) }
      })
    ),
    ledger: superAdminLedgerOf(L),
    createdByTheCompany: [],
    seats: [],
    wallet: walletOf(chain, who),
    service: serviceDoor(raisedAt),
    /* Each wait for the chain is a block passing, so the indexer shows what landed in it. */
    watch: {
      everyMs: 1,
      withinMs: 3,
      sleep: async () => {
        chain.block();
      }
    },
    random: (n: number) => new Uint8Array(n).fill(7)
  });

beforeEach(async () => {
  reached = [];
  asked = [];
  chain = theChain();
  /* The service's store, on the test's own database, holding the company. */
  const { sql } = await freshDatabase();
  const store = await PostgresStore.open(sql);
  await aCompanyMade(store, account({ id: COMPANY_ID, memberUserIds: ['member'] }));
  const deps: CompanyVaultDeps = only("the service's doors", {
    signedIn: signedInByTheTestHeader(() => sql),
    member: companyCheck,
    store,
    company: async (id: string) =>
      id === COMPANY_ID
        ? only('the company on the chain', {
            address: ACCOUNT,
            seats: 1,
            get threshold(): number {
              return notOffered('the company on the chain', 'threshold');
            },
            get vaultThresholds(): readonly { vault: Hex; threshold: number }[] {
              return notOffered('the company on the chain', 'vaultThresholds');
            }
          })
        : null,
    ledger: only("the chain's door", {
      sendVault: async (
        _id: string,
        _what: string,
        _arrival: unknown,
        proven: Uint8Array,
        check: (tx: SubmittedTransaction) => string | null | Promise<string | null>,
        read: (b: Uint8Array) => Promise<SubmittedTransaction>
      ) => {
        const tx = await read(proven);
        const why = await check(tx);
        if (why !== null) throw new NothingWasSent(why);
        chain.take(tx);
        return {
          ref: `tx-${chain.landed.length}`,
          at: new Date().toISOString(),
          transactionHash: `hash-${chain.landed.length}`
        };
      }
    }),
    chain: only('the indexer', {
      contractState: async (address: string) => {
        if (pairUp) await meet();
        return stateAt(chain, address.toLowerCase());
      },
      accountVaults: async (address: string) => (address.toLowerCase() === ACCOUNT ? chain.vaults : []),
      serialize: () => notOffered('the indexer', 'serialize'),
      notesOf: () => notOffered('the indexer', 'notesOf'),
      startingLedgerOf: () => notOffered('the indexer', 'startingLedgerOf'),
      everCreated: async () => notOffered('the indexer', 'everCreated')
    }),
    readers: only('the readers', {
      proven: readProvenTransaction,
      finished: async () => notOffered('the readers', 'finished')
    }),
    committeeChange: committeeChangeWith('undeployed'),
    now: undefined,
    get verifierKeys(): CompanyVaultDeps['verifierKeys'] {
      return notOffered("the service's doors", 'verifierKeys');
    },
    get account(): CompanyVaultDeps['account'] {
      return notOffered("the service's doors", 'account');
    }
  });
  const app = express();
  app.use(companyVaultRoutes(deps));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${portOf(server)}`;
});
afterEach(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

/** Every contract of the company, with the counter the chain holds it at before the change. */
const BEFORE: readonly (readonly [string, bigint])[] = [
  [ACCOUNT, 3n],
  [PAYROLL, 1n],
  [RESERVE, 0n]
];

/**
 * Alice raises the change, Carol signs it with her own key, and Bob's one press signs every contract's update.
 * His signatures for the account and the payroll vault go to the service; the reserve's stay in the file handed back to Alice.
 */
async function raisedJoinedAndSignedByBob(): Promise<{ toAlice: ProposalFile; raisedAt: { at: bigint } }> {
  const raisedAt = { at: -1n };
  const at = () => raisedAt.at;
  const raised = await raiseFromTheChain(deviceOf(alice, at), {
    change: { kind: 'super-admins', committee: TARGET.committee, threshold: TARGET.threshold },
    company: LABEL,
    account: ACCOUNT,
    summary: 'Carol joins the super admins'
  });
  const change = changeOf(raised.file.change);
  raisedAt.at = BigInt(change.contracts[0]!.counter);
  if (raised.joining.length !== 1 || raised.joining[0]!.value !== C.value)
    throw new Error("the change was raised with other joining keys than Carol's");
  const joined = await joinFromAFile(deviceOf(carol, at), proposalFileRead(proposalFileText(raised.file)));
  const byBob = await approveFromAFile(deviceOf(bob, at), joined);
  if (!byBob.asked || chain.landed.length !== 0)
    throw new Error("Bob's wallet was not asked, or something was sent on one signature of two");
  const his = byBob.file.signatures!;
  const kept = await call(`/api/accounts/${COMPANY_ID}/committee-change/signatures`, 'POST', {
    to: TARGET,
    signatures: his
      .filter((s) => s.address !== RESERVE)
      .map((s) => ({ address: s.address, counter: s.counter, index: s.index, signature: s.signature }))
  });
  if (
    z
      .array(z.looseObject({ state: z.string() }))
      .parse(kept.results)
      .some((r) => r.state !== 'kept')
  )
    throw new Error(`the service did not keep Bob's signatures: ${JSON.stringify(kept.results)}`);
  return {
    toAlice: proposalFileRead(proposalFileText({ ...joined, signatures: his.filter((s) => s.address === RESERVE) })),
    raisedAt
  };
}

describe("ONE CHANGE OF THE SUPER ADMINS, FROM A SUPER ADMIN'S DEVICE TO EVERY CONTRACT", () => {
  it("a change raised on a super admin's device lands on the account and then on every vault, the one already at the new committee too", async () => {
    const { toAlice, raisedAt } = await raisedJoinedAndSignedByBob();
    /* Alice's press completes every contract, so her device sends: the account first, then each vault once the account reads current. */
    const byAlice = await approveFromAFile(
      deviceOf(alice, () => raisedAt.at),
      toAlice
    );
    /* RED WHEN: a vault's update is asked for before the account reads the new committee at the indexer. */
    expect.soft(asked.map((x) => [x.address, x.address === ACCOUNT || x.accountReadCurrent])).toEqual([
      [ACCOUNT, true],
      [PAYROLL, true],
      [RESERVE, true]
    ]);
    chain.block();
    /* RED WHEN: a vault is left out, or a joining key's signature is dropped: some contract does not end on the new committee one counter on. */
    for (const [address, counter] of BEFORE) {
      const h = chain.onChain.get(address)!;
      expect.soft([address, sameHeld(h, TARGET), h.counter]).toEqual([address, true, counter + 1n]);
      expect.soft([address, sameHeld(chain.indexed(address)!, TARGET)]).toEqual([address, true]);
    }
    expect.soft(chain.landed.map((x) => x.address)).toEqual([ACCOUNT, PAYROLL, RESERVE]);
    expect.soft(byAlice.done).toBe(true);
    /* RED WHEN: anything in the trace reads a signer, a seat, the signers' thresholds or the directory. */
    expect.soft(reached).toEqual([]);
  });

  it("a vault's update asked for before the account reads the new committee is refused by the service and lands nowhere", async () => {
    const { toAlice } = await raisedJoinedAndSignedByBob();
    /* Alice's wallet signs, and her device is kept from sending, so the vault can be asked for first. */
    const signed = await approveFromAFile({ ...deviceOf(alice, () => 3n), service: undefined }, toAlice);
    const change = changeOf(signed.file.change);
    const forPayroll = signed.file
      .signatures!.filter((s) => s.address === PAYROLL)
      .sort((a, b) => a.index - b.index)
      .map((s) => ({ index: s.index, signature: s.signature }));
    const early = call(`/api/accounts/${COMPANY_ID}/committee-change/send`, 'POST', {
      address: PAYROLL,
      counter: '1',
      to: TARGET,
      signatures: forPayroll,
      change: { company: LABEL, salt: signed.file.salt, change, joined: signed.file.joined }
    });
    /* RED WHEN: the service sends a vault's update while the account does not yet read the committee the change installs. */
    await expect.soft(early).rejects.toThrow(/account does not yet hold this committee/);
    expect.soft(chain.landed).toEqual([]);
    /* RED WHEN: the service reads a signer, a seat, the signers' thresholds or the directory to judge the request. */
    expect.soft(reached).toEqual([]);
  });
});

/**
 * The company's service as one person's device reaches it for a change it keeps: signed in as that person, and, for a
 * super admin, carrying their wallet's signed request; with no one named, as a member with no request.
 */
const serviceAs = (who: ReturnType<typeof person> | null, user = 'member'): SuperAdminService => {
  const headers: Record<string, string> = {
    'x-test-person': who === null ? user : `person-${keyOf(who).value.slice(0, 8)}`
  };
  if (who !== null) {
    const signature = L.signData(
      committeeSigningKeyFor(who, LABEL),
      superAdminRequestBytes(COMPANY_ID, headers['x-test-person']!, ACCOUNT)
    ).value;
    headers[SUPER_ADMIN_HEADER] = superAdminHeaderFor({ key: keyOf(who), signature });
  }
  return {
    raise: async (body) => call(`/api/accounts/${COMPANY_ID}/committee-change/raise`, 'POST', body, headers),
    join: async (body) => call(`/api/accounts/${COMPANY_ID}/committee-change/join`, 'POST', body, headers),
    kept: async () =>
      z
        .array(keptChangeShape)
        .parse(
          (await call(`/api/accounts/${COMPANY_ID}/committee-change/signatures`, 'GET', undefined, headers)).changes
        ),
    keepSignatures: async (body) =>
      call(
        `/api/accounts/${COMPANY_ID}/committee-change/signatures`,
        'POST',
        {
          to: body.to,
          signatures: body.signatures.map((x) => ({
            address: x.address,
            counter: x.counter,
            index: x.index,
            signature: x.signature
          }))
        },
        headers
      )
  };
};
const member = serviceAs(null);
const keptNow = async (chainId?: string): Promise<ProposalFile> => {
  const all = await member.kept();
  const one = chainId === undefined ? (all.length === 1 ? all[0] : undefined) : all.find((c) => c.chainId === chainId);
  if (one === undefined) throw new Error(`the service keeps ${all.length} changes, and not the one asked for`);
  return keptChangeFile(one, ACCOUNT);
};
const raisedBy = async (
  who: ReturnType<typeof person>,
  to: { committee: Key[]; threshold: number }
): Promise<ProposalFile> => {
  const raised = await raiseFromTheChain(
    deviceOf(who, () => 3n),
    {
      change: { kind: 'super-admins', committee: to.committee, threshold: to.threshold },
      company: LABEL,
      account: ACCOUNT,
      summary: ''
    }
  );
  await keepRaisedChange(
    deviceOf(who, () => 3n),
    serviceAs(who),
    raised.file
  );
  return raised.file;
};
const dave = person();
const D = keyOf(dave);

describe('A CHANGE OF THE SUPER ADMINS CARRIED BY THE SERVICE, WITH NO FILE PASSED BY HAND', () => {
  it('raised by Alice, joined by Carol and approved by Bob and Alice, each reading it from the service, it lands on every contract', async () => {
    const at = () => 3n;
    const raised = await raisedBy(alice, TARGET);
    const forCarol = await keptNow();
    expect.soft(forCarol.chainId).toBe(raised.chainId);
    await keepJoin(serviceAs(carol), forCarol, await joinFromAFile(deviceOf(carol, at), forCarol), C);
    const forBob = await keptNow();
    expect.soft(forBob.joined!.map((j) => j.key.value)).toEqual([C.value]);
    const byBob = await approveFromAFile(deviceOf(bob, at), forBob);
    await keepApproval(serviceAs(bob), forBob, byBob.file);
    expect.soft(chain.landed).toEqual([]);
    /* RED WHEN: Bob's signatures do not reach Alice's device through the service: one signature of two never sends. */
    const byAlice = await approveFromAFile(deviceOf(alice, at), await keptNow());
    chain.block();
    for (const [address, counter] of BEFORE) {
      const h = chain.onChain.get(address)!;
      expect.soft([address, sameHeld(h, TARGET), h.counter]).toEqual([address, true, counter + 1n]);
    }
    expect.soft(byAlice.done).toBe(true);
    expect.soft(reached).toEqual([]);
  });

  it('TWO SUPER ADMINS RAISE AT ONE COUNTER: BOTH CHANGES ARE KEPT AND LISTED, AND THE LATER ONE IS APPROVED AND LANDS FROM A SECOND PAGE', async () => {
    const first = await raisedBy(alice, TARGET);
    /* Bob raises after Alice: the two of them, one signature needed. */
    const ONE_OF_TWO = { committee: [A, B], threshold: 1 };
    const later = await raisedBy(bob, ONE_OF_TWO);
    /* RED WHEN: a later raise at the counter is hidden behind the first, or replaces another raiser's change. */
    const kept = await member.kept();
    expect.soft(kept.map((c) => [c.chainId, c.raisedBy.key.value])).toEqual([
      [first.chainId, A.value],
      [later.chainId, B.value]
    ]);
    /* Bob's page approves the change he raised; Alice's page, a second one, finds it listed, approves it and sends it. */
    const forBob = await keptNow(later.chainId);
    await keepApproval(
      serviceAs(bob),
      forBob,
      (
        await approveFromAFile(
          deviceOf(bob, () => 3n),
          forBob
        )
      ).file
    );
    const forAlice = await keptNow(later.chainId);
    const byAlice = await approveFromAFile(
      deviceOf(alice, () => 3n),
      forAlice
    );
    chain.block();
    for (const [address, counter] of BEFORE) {
      const h = chain.onChain.get(address)!;
      expect.soft([address, sameHeld(h, ONE_OF_TWO), h.counter]).toEqual([address, true, counter + 1n]);
    }
    expect.soft(byAlice.done).toBe(true);
  });

  it("A RAISE SIGNED BY A KEY NOT ON THE CHAIN'S COMMITTEE KEEPS NOTHING", async () => {
    const raised = await raiseFromTheChain(
      deviceOf(alice, () => 3n),
      {
        change: { kind: 'super-admins', committee: TARGET.committee, threshold: TARGET.threshold },
        company: LABEL,
        account: ACCOUNT,
        summary: ''
      }
    );
    /* Carol's key is on the new committee, so her wallet signs the change; it is not on the account's committee now. */
    const byCarol = keepRaisedChange(
      deviceOf(carol, () => 3n),
      serviceAs(carol),
      raised.file
    );
    /* RED WHEN: the service keeps a change no super admin on the chain's committee signed. */
    await expect
      .soft(byCarol)
      .rejects.toThrow(
        /not on the committee holding the company's account|not a super admin|no change kept here names it/
      );
    expect.soft(await member.kept()).toEqual([]);
  });

  it("A RAISE IS KEPT ONLY FROM ITS RAISER'S OWN REQUEST: A MEMBER RE-POSTING IT WIPES NOTHING, AND AN OLDER RAISE DOES NOT DISPLACE A NEWER ONE", async () => {
    const older = await raisedBy(alice, { committee: [A, B], threshold: 1 });
    const olderKept = (await member.kept())[0]!;
    const newer = await raisedBy(alice, TARGET);
    await keepJoin(
      serviceAs(carol),
      await keptNow(newer.chainId),
      await joinFromAFile(
        deviceOf(carol, () => 3n),
        await keptNow(newer.chainId)
      ),
      C
    );
    const newerKept = (await member.kept()).find((c) => c.chainId === newer.chainId)!;
    const { chainId: _n, joined: _j, ...again } = newerKept;
    const { chainId: _o, joined: _k, ...olderAgain } = olderKept;
    /* RED WHEN: a member with no request of the raiser's own keeps a raise, wiping the joins kept with it. */
    await expect.soft(member.raise(again)).rejects.toThrow(/raiser's own signed request/);
    /* RED WHEN: another super admin posts the raiser's older raise and it displaces the newer one. */
    await expect.soft(serviceAs(bob).raise(olderAgain)).rejects.toThrow(/raiser's own signed request/);
    /* The raiser posting a change already kept changes nothing: its joins stay. */
    await serviceAs(alice).raise(again);
    const now = await member.kept();
    expect.soft(now.map((c) => [c.chainId, c.joined.map((j) => j.key.value)])).toEqual([[newer.chainId, [C.value]]]);
    expect.soft(older.chainId).not.toBe(newer.chainId);
  });

  it('TWO JOINING KEYS SIGNING AT ONCE ARE BOTH KEPT', async () => {
    const both = await raisedBy(alice, { committee: [A, B, C, D], threshold: 2 });
    const file = await keptNow(both.chainId);
    const [byCarol, byDave] = await Promise.all([
      joinFromAFile(
        deviceOf(carol, () => 3n),
        file
      ),
      joinFromAFile(
        deviceOf(dave, () => 3n),
        file
      )
    ]);
    /* RED WHEN: one join written over another, read before either was kept, drops it. */
    pairUp = true;
    await Promise.all([
      keepJoin(serviceAs(carol), file, byCarol, C),
      keepJoin(serviceAs(dave), file, byDave, D)
    ]).finally(() => {
      pairUp = false;
    });
    expect
      .soft((await keptNow(both.chainId)).joined!.map((j) => j.key.value).sort())
      .toEqual([C.value, D.value].sort());
  });

  it('A JOIN FROM A KEY THE KEPT CHANGE DOES NOT ADD KEEPS NOTHING', async () => {
    const raised = await raisedBy(alice, TARGET);
    const file = await keptNow(raised.chainId);
    const joinedByCarol = await joinFromAFile(
      deviceOf(carol, () => 3n),
      file
    );
    const signature = joinedByCarol.joined![0]!.signature;
    /* Bob stays on the committee, so the change does not add his key; a stranger's key is not in it at all. */
    const stranger = keyOf(person());
    for (const key of [B, stranger]) {
      /* RED WHEN: the service keeps a joining signature from a key the change does not add. */
      await expect
        .soft(member.join({ chainId: file.chainId, joined: { key, signature } }))
        .rejects.toThrow(/not one the kept change adds/);
    }
    /* RED WHEN: a signature that is not the joining key's own is kept. */
    await expect
      .soft(member.join({ chainId: file.chainId, joined: { key: C, signature: file.chainId.repeat(2) } }))
      .rejects.toThrow(/not the joining key's own/);
    expect.soft((await keptNow()).joined).toEqual([]);
  });

  it("a change that takes the raiser's own key off is refused on the raiser's device, saying another super admin raises it", async () => {
    const raised = await raiseFromTheChain(
      deviceOf(alice, () => 3n),
      {
        change: { kind: 'super-admins', committee: [B, C], threshold: 2 },
        company: LABEL,
        account: ACCOUNT,
        summary: ''
      }
    );
    /* RED WHEN: a raiser leaving the committee is asked to sign, or the refusal does not say what clears it. */
    const refused = keepRaisedChange(
      deviceOf(alice, () => 3n),
      serviceAs(alice),
      raised.file
    );
    await expect.soft(refused).rejects.toBeInstanceOf(RaiserLeaves);
    await expect.soft(refused).rejects.toThrow(/another super admin raises it/);
    expect.soft(await member.kept()).toEqual([]);
  });
});
