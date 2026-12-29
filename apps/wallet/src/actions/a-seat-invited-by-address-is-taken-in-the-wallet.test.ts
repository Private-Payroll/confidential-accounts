import { randomBytes } from 'node:crypto';

import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { addressFor } from 'midnight-identity';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import type { ActEnded, ActingChannel, StepAt } from 'midnight-identity/profile/channel';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { companyFingerprint } from 'midnight-identity/profile/fingerprint';
import { type AccountHoldersRead, signDirectoryEntry } from 'midnight-identity/profile/records-key';
import type { ActRequest } from 'midnight-identity/profile/request';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { pureCircuits } from 'vaults-contracts/account';
import { fromHex, type Hex, type Sealed, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  type InvitationOffer,
  type Inviter,
  newInvitationToken,
  sealOffer,
  signOffer,
  signSeatInvitation,
  utcMomentOf
} from 'vaults-core/core/invitation.js';
import { inboxPublicKey, openFromInbox } from 'vaults-core/core/sealed-records.js';
import { proveSeatKeys } from 'vaults-core/core/seat-invite-proof.js';
import { seatBlinding } from 'vaults-core/core/seat-opening.js';
import { rightsOfRole, scopeOfRole } from 'vaults-core/core/seat-rights.js';
import { storedSignerLeaf } from 'vaults-core/core/signer-leaf.js';
import type { PendingSignerPayload } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { sealingKeyPairOf } from 'vaults-core/midnight/on-chain-seal.js';
import { retirementDigestOf } from 'vaults-core/midnight/retirement-digest.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { type Keyring, withoutPendingSeats } from 'vaults-web-shared/keyring-blob.js';
import type { AnsweredCall } from 'vaults-web-shared/service-asks.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import type { InvitedSeatOnTheWire } from 'vaults-web-shared/vault-worker-client.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { carriesASecret, forgetWatched } from '../keyring/nothing-secret-crosses.js';
import { neverTaken } from '../keyring/seat-never-taken.js';
import { aChainServing, intent, nothingElse, WORDS } from './a-company-reach.test-support.js';
import { type ActionDefinition, type StepContext, StepRefused } from './definition.js';
import { ownWalletOver } from './own-wallet-double.test-support.js';
import { ActionStopped, runAction } from './run.js';
import { seatInvitedAction } from './seat-invited.js';
import { fieldOf, isSealed, type SeatInvitedReach } from './seat-invited-reach.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { stepOverItsCall, viewsOfTheStep } from './step-views.test-support.js';

/* A signer invited by address takes the seat from their own wallet, from the link's token alone; the chain and builder
 * are stood in, and the proof itself is made in apps/wallet/src/chain's seat test. */

const NET = 'undeployed' as const;
const LABEL = drawCompanyLabel();
const ACCOUNT = 'c0'.repeat(32);
const COMPANY = 'acc_1';
const KEY = '11'.repeat(32) as Hex;
const dee = identityFromSecret(newSecret());
const DEES_ADDRESS = addressFor(dee.moneyAt(0).zswap, NET).bech32;

/* The inviting seat: a wallet's signed entry for the company, its filing key and its opening. */
const inviterWallet = identityFromSecret(new Uint8Array(32).fill(9));
const INVITER_SECRET = toHex(new Uint8Array(randomBytes(32))) as Hex;
/* The same seat's entry signed for the company `label` and `account` name, so an offer made for another company still opens as signed. */
const inviterFor = (label: string, account: string): Inviter => ({
  committeeKey: committeeKeyFor(inviterWallet, companyLabelFrom(label)),
  statement: signDirectoryEntry(
    inviterWallet,
    companyLabelFrom(label),
    accountAddressFrom(account),
    new Uint8Array(32).fill(3),
    signingPublicKeyOf(INVITER_SECRET),
    'ab'.repeat(32)
  ),
  opening: {
    publicKey: '01'.repeat(32),
    scope: '02'.repeat(32),
    blinding: '03'.repeat(32),
    salt: '04'.repeat(32),
    walletKey: { tag: 'schnorr', value: '05'.repeat(32) }
  }
});

/* `made` varies what the offer says about the company it is for, which the link the person pressed must agree with. */
const anOffer = (
  address = DEES_ADDRESS,
  scope = scopeOfRole('approver'),
  proposal = '77'.repeat(32) as Hex,
  made: { label?: string; account?: string; company?: string; expiresAt?: number; threshold?: string } = {}
) => {
  const token = newInvitationToken();
  const coinKey = String(ZswapSecretKeys.fromSeed(dee.moneyAt(0).zswap).coinPublicKey).toLowerCase() as Hex;
  const salt = toHex(new Uint8Array(randomBytes(32))) as Hex;
  const invite = {
    address: MidnightCommitments.inviteAddressOf(coinKey, salt).toLowerCase() as Hex,
    salt,
    scope,
    ...(made.threshold === undefined ? {} : { threshold: made.threshold })
  };
  const proposalSalt = '88'.repeat(32) as Hex;
  /* Offered every right on every vault, Dee is invited as an admin; offered an approver's rights, as an approver. */
  const role = scope === MidnightCommitments.allVaults().toLowerCase() ? ('admin' as const) : ('approver' as const);
  const invited = signSeatInvitation(
    {
      company: made.company ?? COMPANY,
      invitation: invitationIdOf(token),
      person: 'adr_00000000000000000000',
      name: 'dee',
      role,
      invite,
      proposal
    },
    INVITER_SECRET
  );
  const offer: InvitationOffer = {
    company: made.company ?? COMPANY,
    companyName: 'Acme',
    label: companyLabelFrom(made.label ?? LABEL),
    account: accountAddressFrom(made.account ?? ACCOUNT),
    inboxPublicKey: inboxPublicKey(KEY, COMPANY),
    expiresAt: made.expiresAt ?? Date.now() + 3_600_000,
    madeAt: utcMomentOf(Date.now()),
    inviter: inviterFor(made.label ?? LABEL, made.account ?? ACCOUNT),
    for: {
      kind: 'signer',
      name: 'dee',
      role,
      seat: { nonce: '9a'.repeat(32) as Hex, secret: '9b'.repeat(32) as Hex },
      invited,
      byAddress: { address, proposalSalt }
    }
  };
  return { token, sealed: sealOffer(signOffer(offer, INVITER_SECRET), token), invite, proposal, proposalSalt, coinKey };
};

/* Dee's own seat `n` for the company at `scope`: its signing secret and its leaf. */
const deesSeat = (n: number, scope: Hex) => {
  const keys = seatKeysFor(dee, LABEL, n);
  const walletKey = { tag: 'schnorr' as const, value: String(committeeKeyFor(dee, LABEL).value).toLowerCase() };
  const signingSecret = toHex(keys.signingSecret).toLowerCase() as Hex;
  const leaf = storedSignerLeaf(
    { signingSecret, blinding: seatBlinding(walletKey, toHex(keys.salt)) as Hex, scope },
    MidnightCommitments
  ).toLowerCase();
  return { signingSecret, leaf, walletKey };
};

interface ChainNow {
  seats?: string[];
  took?: string | null;
  tookFromSecondRead?: string;
  reads?: number;
  noRoles?: boolean;
  rolesUnread?: boolean;
  founding?: string;
  foundingCommittee?: AccountHoldersRead['foundingCommittee'];
  /* The approvals a change of who is seated needs, as the chain holds it now: 1 unless a case gives another. */
  seatBar?: number;
  /* What the account recorded under each key of its roles: a retirement's digest under the key of the seat it removed. */
  recorded?: Readonly<Record<string, string>>;
  /* The person's own wallet hands the seat over and then loses its answer. */
  goneAround?: boolean;
  /* The time of the newest block; this device's own time unless a case gives another. */
  time?: number;
}

interface Seen {
  /* Each finished call the person's own wallet sent. */
  sent: string[];
  asked: Record<string, unknown>[];
  built: InvitedSeatOnTheWire[];
  order: string[];
  rolesAsked: string[][];
  kept: Keyring;
  namedAsked: unknown[];
  moves: { chain: boolean; left: { seats: readonly string[]; approvals: number } }[];
  /* What the step asked the person to confirm, each time it asked. */
  confirmed: unknown[];
}
const newSeen = (): Seen => ({
  sent: [],
  asked: [],
  built: [],
  order: [],
  rolesAsked: [],
  kept: { accounts: {} },
  namedAsked: [],
  moves: [],
  confirmed: []
});
interface Opts {
  held?: Keyring;
  keyring?: false;
  acceptAnswers?: { status: number; body: unknown }[];
  into?: Seen;
  /* The service has closed the offer and answers 410: as used (true), or as the reason named. */
  offerGone?: boolean | 'used' | 'expired' | 'withdrawn';
  /* What the service says the company's directory already names among the leaves and keys asked about; an error or a refusal instead. */
  named?:
    { leaves?: readonly string[]; keys?: readonly string[] } | 'error' | 'refused' | 'used' | 'expired' | 'unreadable';
  /* The action made once for the wallet's lifetime, as the registry makes it, shared by the runs given it. */
  action?: ReturnType<typeof seatInvitedAction>;
  /* The sign-in the page names: Dee's unless a case gives another, or none. */
  person?: string | null;
  /* The account this wallet's saved keys pin the company's label to; none unless a case gives one. */
  pinned?: string;
  /* The person presses Stop at the company's fingerprint, rather than Confirm. */
  differs?: boolean;
  /* Runs the action through the wallet's own runner, and puts how it ended here. */
  throughTheRunner?: ActEnded[];
  /* Where the registry entry the steps name owed is put, when a case asks. */
  owed?: unknown[];
}

/* The action's reach: a stood-in chain and builder that answer for the run going on now, so one action made for a
 * wallet's lifetime can be run more than once. */
/* What the stood-in chain, builder and service answer for the run going on now. */
let live: { o: ReturnType<typeof anOffer>; chain: ChainNow; seen: Seen } | null = null;
const now = () => live!;

/* The proven seat the stood-in builder returns, in the words a stood-in wallet reads as the one call to `seatInvited`. */
const PROVEN = Buffer.from(JSON.stringify({ circuit: 'seatInvited' })).toString('base64');

const reachNow = (): SeatInvitedReach => ({
  network: NET,
  commitments: async () => MidnightCommitments,
  retiredSeatKeyOf: async () => pureCircuits.retiredSeatKeyOf,
  /* Asked for nothing here: the registry write the steps name owed is the run's, after them. */
  accountBuilder: nothingElse('the registry entry, which the run writes after the steps'),
  chain: () =>
    aChainServing({
      callState: async () => ({ blockHash: '00', accountState: 'AA==', parameters: 'BB==' }),
      indexer: { indexerUri: 'https://i.example', indexerWsUri: 'wss://i.example' },
      holders: async () => ({
        ...holdersAdopting([]),
        account: accountAddressFrom(ACCOUNT),
        seats: now().chain.seats ?? [],
        founding: now().chain.founding ?? 'f0'.repeat(32),
        foundingCommittee: now().chain.foundingCommittee ?? [],
        seatBar: now().chain.seatBar ?? 1
      }),
      ...(now().chain.noRoles === true
        ? {}
        : {
            roles: async (_a: unknown, _l: unknown, keys: readonly string[]) => {
              now().seen.rolesAsked.push([...keys]);
              if (now().chain.rolesUnread === true) return { key: 'act.company.why.unreadable' };
              return keys.map((key) => ({
                key,
                value: now().chain.recorded?.[key] ?? null
              }));
            }
          }),
      ownWallet: () =>
        ownWalletOver(
          {
            takes: (tx) => {
              now().seen.order.push('sent');
              now().seen.sent.push(tx);
              if (now().chain.goneAround === true) throw new Error('the node dropped the connection');
            }
          },
          [],
          { account: ACCOUNT }
        )
    }),
  builder: () =>
    aWorkerAnswering({
      accountPresence: async () => ({
        held: true,
        blockHeight: 9,
        blockTime: now().chain.time ?? Date.now(),
        transactions: [],
        ttl: null
      }),
      invitedSeats: async (asked) => {
        const c = now().chain;
        c.reads = (c.reads ?? 0) + 1;
        /* `tookFromSecondRead` is a seat the history shows only after the first read: another took the invitation while this wallet kept its own seat. */
        return {
          ...Object.fromEntries(asked.proposals.map((p) => [p, null])),
          [now().o.proposal]:
            c.tookFromSecondRead !== undefined && c.reads >= 2 ? c.tookFromSecondRead : (c.took ?? null)
        };
      },
      seatInvited: async (input: InvitedSeatOnTheWire) => {
        now().seen.order.push('prove');
        now().seen.built.push(input);
        return PROVEN;
      }
    })
});

/** A step's context but for what its calls make of it, and the calls themselves. */
type StepParts = Omit<StepContext, 'invitations' | 'fees' | 'viewFor' | 'movesWhoHolds' | 'sendStraight'> &
  Partial<Omit<StepContext, 'movesWhoHolds'>> & { readonly call: AnsweredCall; readonly movesWhoHolds: unknown };

/* The action run by the wallet's own runner, which counts each call by the action's list and asks by its own rule; every
 * other door of a step is the test's. */
const ranByTheRunner = async (action: ActionDefinition, parts: StepParts) => {
  const { ended } = await runAction({
    definition: {
      ...action,
      check: async () => null,
      steps: (i) =>
        action.steps(i).map((s) => ({
          ...s,
          run: (c: StepContext) =>
            s.run({ ...stepOverItsCall(parts), invitations: c.invitations, fees: c.fees, confirm: c.confirm })
        }))
    },
    request: standIn<ActRequest>({ kind: 'act', nonce: 'n1', expiresAt: Date.now() + 600_000, intent: parts.intent }),
    channel: standIn<ActingChannel>({
      step: () => true,
      call: async (_at: StepAt, method: 'GET' | 'PUT' | 'POST', path: string, body?: string) => ({
        of: 'answered' as const,
        ...(await parts.call(method, path, body))
      }),
      answer: () => true
    }),
    held: parts.held,
    stop: new AbortController().signal,
    confirm: async (lines) => {
      await parts.confirm(lines);
      return true;
    }
  });
  return ended;
};

/* Runs both steps against a stood-in chain, builder and service, with saved keys that keep what the action keeps. */
const run = async (o: ReturnType<typeof anOffer>, chain: ChainNow = {}, opts: Opts = {}) => {
  const seen = opts.into ?? newSeen();
  const { asked, order } = seen;
  if (opts.held !== undefined) seen.kept = opts.held;
  if (opts.pinned !== undefined) seen.kept = pinnedIn(seen.kept, LABEL, opts.pinned);
  live = { o, chain, seen };
  const answers = [...(opts.acceptAnswers ?? [])];
  const parts: StepParts = {
    intent: intent('seat-invited', { company: LABEL, account: ACCOUNT, record: COMPANY, token: o.token }),
    asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
    person: opts.person === undefined ? 'dee' : opts.person,
    held: { identity: dee, secret: newSecret(), account: 0 },
    at: { step: 1, steps: 2 },
    signal: new AbortController().signal,
    ...(opts.owed === undefined
      ? {}
      : {
          registryEntryOwed: (write: unknown) => {
            opts.owed!.push(write);
          }
        }),
    call: async (method: string, path: string, body?: string) => {
      if (method === 'GET') {
        if (opts.offerGone !== undefined && opts.offerGone !== false) {
          return {
            status: 410,
            body: { refused: opts.offerGone === true ? 'used' : opts.offerGone, error: 'this invitation is closed' }
          };
        }
        return {
          status: 200,
          body: { offer: o.sealed, kind: 'signer', expiresAt: new Date(Date.now() + 1e6).toISOString() }
        };
      }
      /* No payer pays here, so the person's own DUST does, on their yes. */
      if (path.endsWith('/fee')) return { status: 503, body: { error: 'no fee is paid here' } };
      if (path.endsWith('/seats-named')) {
        seen.namedAsked.push(JSON.parse(body!));
        if (opts.named === 'error') throw new Error('the service could not be reached');
        if (opts.named === 'refused') return { status: 410, body: { refused: 'withdrawn', error: 'taken back' } };
        if (opts.named === 'used' || opts.named === 'expired')
          return { status: 410, body: { refused: opts.named, error: 'closed' } };
        if (opts.named === 'unreadable') return { status: 503, body: { error: 'the chain could not be read' } };
        return { status: 200, body: { leaves: opts.named?.leaves ?? [], keys: opts.named?.keys ?? [] } };
      }
      order.push('accept-signer');
      asked.push(JSON.parse(body!));
      return answers.shift() ?? { status: 201, body: { id: 'sgn_dee' } };
    },
    tell: () => undefined,
    show: () => undefined,
    releaseReadKeys: nothingElse('handing a page read keys'),
    sentByTheWallet: nothingElse('sending straight to the chain'),
    /* The person compares the company's fingerprint: Confirm, unless a case has them press Stop. */
    confirm: async (lines: readonly unknown[]) => {
      order.push('confirm');
      seen.confirmed.push(lines);
      if (opts.differs === true) throw new ActionStopped('stopped');
    },
    /* The person says yes when their own DUST is offered for a fee. */
    confirmFee: async () => true,
    /* What the step said its send moves: whether it names the seat's own call, and the holders it leaves. */
    movesWhoHolds: (
      sends: readonly object[],
      move: (h: { seats: readonly string[]; approvals: number }) => { seats: readonly string[]; approvals: number }
    ) => {
      seen.moves.push({
        chain: sends.some((s) => (s as { circuit?: string }).circuit === 'seatInvited'),
        left: move({ seats: ['a1'.repeat(32)], approvals: 1 })
      });
    },
    /* The runner's door for a seat this wallet sends itself, with no read of the company to check here. */
    sendStraight: viewsOfTheStep(async () => {
      throw new Error('a seat taken by address reads nothing of the company here');
    }).sendStraight,
    keyring:
      opts.keyring === false
        ? null
        : {
            open: () => ({
              read: () => seen.kept,
              metadata: nothingElse('reading the metadata of the keys'),
              seal: nothingElse('sealing the keys'),
              letGo: nothingElse('letting the keys go')
            }),
            keep: async (f: (k: Keyring) => Keyring) => {
              order.push('keep');
              seen.kept = f(seen.kept);
            },
            letSeatsGo: (reads) => {
              order.push('let go');
              const over = [...reads].filter(([key, read]) => neverTaken(seen.kept, key, read));
              if (over.length < reads.size) throw new Error('one of those seats may have been taken');
              seen.kept = withoutPendingSeats(
                seen.kept,
                over.map(([key]) => key)
              );
            }
          }
  };
  const action = opts.action ?? seatInvitedAction(reachNow());
  if (opts.throughTheRunner !== undefined) {
    opts.throughTheRunner.push(await ranByTheRunner(action, parts));
    return seen;
  }
  const ctx = stepOverItsCall(parts);
  for (const s of action.steps(ctx.intent)) await s.run(ctx);
  return seen;
};

/** `leaf`'s retirement, as the account records it once it carried the removal. */
const RETIREMENT = { threshold: 1 };
/** What the account recorded as it carried `leaf`'s removal under the key of its seat: the digest of `terms`, or the empty mark for none. */
const recordedFor = (leaf: string, terms: typeof RETIREMENT | null = RETIREMENT): Record<string, string> => ({
  [toHex(pureCircuits.retiredSeatKeyOf(fromHex(leaf as Hex))).toLowerCase()]: retirementDigestOf(
    COMPANY,
    leaf,
    terms ?? undefined
  )
});

/** The seat sealed to the company's inbox in a request to be admitted. @throws when the request carries none */
const sealedWaitingOf = (body: Record<string, unknown> | undefined): { ephemeral: Hex } & Sealed => {
  const waiting = body?.['waiting'];
  const ephemeral = fieldOf(waiting, 'ephemeral');
  if (!isSealed(waiting) || typeof ephemeral !== 'string')
    throw new Error('the request to be admitted carries no sealed seat');
  return { ...waiting, ephemeral: ephemeral as Hex };
};

/** The question of which seats the company names, as the wallet asked it. @throws when it is not one */
const namedAskOf = (body: unknown): { acceptance: string; leaves: string[]; keys: string[] } => {
  const acceptance = fieldOf(body, 'acceptance');
  const leaves = fieldOf(body, 'leaves');
  const keys = fieldOf(body, 'keys');
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((v) => typeof v === 'string');
  if (typeof acceptance !== 'string' || !strings(leaves) || !strings(keys)) throw new Error('the question is not one');
  return { acceptance, leaves, keys };
};

describe('a seat invited by address is taken in the wallet, by the wallet that holds the address', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("names the seat's registry entry owed once it is saved, only while the company is pinned to the page's account and the chain seats it", async () => {
    const leaf = String((await run(anOffer())).asked[0]!.leaf);
    const owedWith = async (pinned: string | undefined, seats: readonly string[]): Promise<number> => {
      const owed: unknown[] = [];
      const seen = newSeen();
      /* The chain seats the seat only once it is taken: before, this wallet would be refused as already seated. */
      const chain = {
        get seats() {
          return seen.order.includes('accept-signer') ? [...seats] : [];
        }
      };
      await run(anOffer(), chain, { owed, into: seen, ...(pinned === undefined ? {} : { pinned }) });
      return owed.length;
    };
    /* RED WHEN: a saved seat pinned to this account and seated on the chain owes no entry. */
    expect(await owedWith(ACCOUNT, [leaf])).toBe(1);
    /* RED WHEN: the joiner's seat, confirmed and seated, is not pinned when it is saved, so its entry is never owed. */
    expect(await owedWith(undefined, [leaf])).toBe(1);
    /* RED WHEN: a label pinned to another account is seated at all. */
    await expect(owedWith('f0'.repeat(32), [leaf])).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.pinned-elsewhere' }
    });
    /* RED WHEN: an entry is owed, or the company pinned, for a seat the chain does not hold. */
    expect(await owedWith(ACCOUNT, [])).toBe(0);
    expect(await owedWith(undefined, [])).toBe(0);
  });

  it("asks the person to compare the company's fingerprint before it keeps a seat, keeps it confirmed, and keeps nothing on a Stop", async () => {
    const o = anOffer();
    const yes = await run(o);
    /* RED WHEN: the step keeps a seat without the person comparing the company's fingerprint, or shows another company's. */
    expect(yes.confirmed).toEqual([
      [
        {
          key: 'act.seat-invited.confirm.fingerprint',
          values: { fingerprint: companyFingerprint(LABEL, accountAddressFrom(ACCOUNT)) }
        },
        { key: 'act.seat-invited.confirm.differs' }
      ]
    ]);
    /* RED WHEN: the seat is kept without the person's It matches, so it could be pinned for an account they never compared. */
    expect(Object.values(yes.kept.pendingSeats ?? {})[0]?.joining?.confirmed).toBe(true);
    const no = newSeen();
    /* RED WHEN: a Stop at the fingerprint still keeps, proves or sends anything. */
    await expect(run(o, {}, { into: no, differs: true })).rejects.toBeInstanceOf(ActionStopped);
    expect([no.order, no.kept, no.built]).toEqual([['confirm'], { accounts: {} }, []]);
  });

  it("is asked by the wallet's own runner, which asks nothing once an action wrote anything", async () => {
    const throughTheRunner: ActEnded[] = [];
    const seen = await run(anOffer(), {}, { throughTheRunner });
    expect(seen.namedAsked).toHaveLength(1);
    /* RED WHEN: a question asked of the service before the fingerprint is counted as a write, so no invited signer can ever take a seat. */
    expect(throughTheRunner).toEqual([expect.objectContaining({ ended: 'done' })]);
    expect(seen.confirmed).toHaveLength(1);
  });

  it('refuses a label this wallet pinned to another account before it derives, reads or keeps anything', async () => {
    const seen = newSeen();
    /* RED WHEN: the seating derives a seat for, reads, or seals an opening to a second account under a label this wallet pinned. */
    await expect(run(anOffer(), {}, { into: seen, pinned: 'f0'.repeat(32) })).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.pinned-elsewhere' }
    });
    expect([seen.order, seen.built, seen.rolesAsked, seen.namedAsked]).toEqual([[], [], [], []]);
  });

  it('with no sign-in named by the page, nothing is kept, proved or sent, and no seat is taken', async () => {
    const seen = newSeen();
    /* RED WHEN: the seat is taken on the network, and the threshold maybe raised, for a request every device would refuse. */
    await expect(run(anOffer(), {}, { person: null, into: seen })).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.no-sign-in' }
    });
    expect(seen.asked).toEqual([]);
    expect(seen.order).toEqual([]);
    expect(seen.built).toEqual([]);
  });

  it("the wallet hands the seat builder its own seat's keys and the address's coin key, sends what the builder returns from the person's own wallet, and asks to be admitted", async () => {
    const o = anOffer();
    const { sent, asked, built, kept, order } = await run(o);
    expect(built).toHaveLength(1);
    const b = built[0]!;
    /* RED WHEN: the seat builder is handed another proposal or salt than the offer's, or a coin key not the typed address's. */
    expect(b).toMatchObject({
      account: ACCOUNT,
      proposal: o.proposal,
      proposalSalt: o.proposalSalt,
      invite: { addressSalt: o.invite.salt }
    });
    expect(MidnightCommitments.coinPublicKeyOf(b.invite.coinSecretKey as Hex).toLowerCase()).toBe(o.coinKey);
    /* RED WHEN: the seat builder is handed a seat other than the wallet's own seat 0 for this company, or rights other than the invitation's. */
    const own = seatKeysFor(dee, LABEL, 0);
    expect(b.material.signingSecret).toBe(toHex(own.signingSecret));
    expect(b.material.scope).toBe(o.invite.scope);
    /* RED WHEN: the seat is proved without its own sealing key, so a secret run waits for the person to come back. */
    expect(b.sealingKey).toBe(toHex(sealingKeyPairOf(own.sealingSeed).publicKey));
    /* RED WHEN: the rights an approver is seated with are not kept with the seat, so no run it approves proves. */
    expect(sent).toEqual([PROVEN]);
    /* The request to be admitted opens with the company's key and carries the seat's public halves, not its secrets. */
    const waiting = openFromInbox<PendingSignerPayload>(sealedWaitingOf(asked[0]), COMPANY, KEY);
    expect(waiting).toMatchObject({
      name: 'dee',
      role: 'approver',
      person: 'dee',
      signingPublicKey: signingPublicKeyOf(toHex(own.signingSecret) as Hex).toLowerCase()
    });
    /* RED WHEN: the request's proof does not cover the sign-in it is sealed for and the invitation it answers. */
    const published = {
      signingPublicKey: waiting.signingPublicKey,
      wrappingPublicKey: waiting.wrappingPublicKey,
      leafCommitment: waiting.leafCommitment
    };
    const seatOffered = { accountId: COMPANY, nonce: '9a'.repeat(32) as Hex, secret: '9b'.repeat(32) as Hex };
    expect(waiting.seatProof).toEqual(
      proveSeatKeys(seatOffered, published, { person: 'dee', invitationId: invitationIdOf(o.token) })
    );
    expect(waiting.seatProof).not.toEqual(
      proveSeatKeys(seatOffered, published, { person: 'mallory', invitationId: invitationIdOf(o.token) })
    );
    expect(JSON.stringify(asked)).not.toContain(toHex(own.signingSecret));
    expect(JSON.stringify(asked)).not.toContain(b.invite.coinSecretKey);
    /* RED WHEN: the seat taken is not kept in the saved keys, under the request the company filed. */
    expect(kept.accounts[COMPANY]).toMatchObject({
      signerId: 'sgn_dee',
      signingSecret: toHex(own.signingSecret),
      scope: o.invite.scope,
      seat: 0,
      rights: rightsOfRole('approver')
    });
    /* RED WHEN: the seat is kept only after its proof is sent, or only after the one-shot request to be admitted, or before the person confirmed the company's fingerprint. */
    expect(order).toEqual(['confirm', 'keep', 'prove', 'sent', 'accept-signer', 'keep']);
    const pending = Object.values(kept.pendingSeats ?? {});
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      accountId: COMPANY,
      signingSecret: toHex(own.signingSecret),
      scope: o.invite.scope,
      rights: rightsOfRole('approver'),
      seat: 0,
      invited: { terms: { proposal: o.proposal } }
    });
    expect(pending[0]?.opening).toEqual(kept.accounts[COMPANY]?.opening);
  });

  it('the seat is proved with the threshold the signed invitation sets once it is taken, and 0 where it sets none', async () => {
    const one = 'a1'.repeat(32);
    /* RED WHEN: the wallet proves the seat with another threshold than the one the signers approved, which the chain refuses. */
    expect(
      (await run(anOffer(undefined, undefined, undefined, { threshold: '2' }), { seats: [one] })).built[0]!.newThreshold
    ).toBe('2');
    /* RED WHEN: an invitation that sets no threshold is proved with one. */
    expect((await run(anOffer(), { seats: [one] })).built[0]!.newThreshold).toBe('0');
  });

  it("the seat's send is said to seat its own leaf, at the threshold the invitation sets", async () => {
    for (const threshold of ['2', undefined]) {
      const seen = await run(anOffer(undefined, undefined, undefined, threshold === undefined ? {} : { threshold }), {
        seats: ['a1'.repeat(32)]
      });
      /* RED WHEN: the seat's send is taken for another signer's change, or says another leaf than the one it asks to be admitted with, or another threshold. */
      expect(seen.moves, String(threshold)).toEqual([
        {
          chain: true,
          left: { seats: ['a1'.repeat(32), seen.asked[0]!['leaf']], approvals: threshold === undefined ? 1 : 2 }
        }
      ]);
    }
  });

  it('RED WHEN: a threshold above the seats held once this one is taken is proved and sent, which the chain refuses', async () => {
    const seen = newSeen();
    await expect(
      run(anOffer(undefined, undefined, undefined, { threshold: '3' }), { seats: ['a1'.repeat(32)] }, { into: seen })
    ).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.threshold-above-the-seats', values: { threshold: '3', seats: 2 } }
    });
    expect(seen.built).toEqual([]);
    expect(seen.sent).toEqual([]);
  });

  it('a seat the wallet sent to the chain itself, whose answer was then lost, is said as perhaps taken, never as not taken', async () => {
    const seen = newSeen();
    await expect(run(anOffer(), { goneAround: true }, { into: seen })).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.may-be-sent' }
    });
    /* RED WHEN: after the person's own wallet handed the seat to the network, the step says it was not taken, so it is taken again. */
    expect(seen.order).toContain('sent');
  });

  it('RED WHEN: the wallet takes a seat offered to an address it does not hold', async () => {
    const other = addressFor(identityFromSecret(newSecret()).moneyAt(0).zswap, NET).bech32;
    await expect(run(anOffer(other))).rejects.toMatchObject({ words: { key: 'act.seat-invited.why.not-held' } });
  });

  it('a step taken up again does not take the seat twice, and refuses a seat the history shows another took', async () => {
    const o = anOffer();
    const { leaf } = deesSeat(0, o.invite.scope);
    const again = await run(o, { seats: [leaf], took: leaf });
    expect(again.built).toEqual([]);
    expect(again.sent).toEqual([]);
    const err = await run(anOffer(), { took: '5a'.repeat(32) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StepRefused);
    expect(err).toMatchObject({ words: { key: 'act.seat-invited.why.taken-by-another' } });
  });

  it('RED WHEN: the history shows the invitation taken at another leaf once this wallet has kept its seat, and the seat is still proved and sent', async () => {
    const into = newSeen();
    const err = await run(anOffer(), { tookFromSecondRead: '5a'.repeat(32) }, { into }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StepRefused);
    expect(err).toMatchObject({ words: { key: 'act.seat-invited.why.taken-by-another' } });
    /* The seat was kept before the second look at the history; nothing was proved, sent or asked for after it. */
    expect(into.order).toEqual(['confirm', 'keep']);
  });

  it('RED WHEN: an offer for another company, label or account than the link names, or one that has expired, is opened, and a seat is kept for it', async () => {
    const refusedBefore = async (o: ReturnType<typeof anOffer>, key: string) => {
      const into = newSeen();
      const err = await run(o, {}, { into }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(StepRefused);
      expect(err).toMatchObject({ words: { key: `act.seat-invited.why.${key}` } });
      expect(into.order).toEqual([]);
    };
    const same = [DEES_ADDRESS, MidnightCommitments.allVaults().toLowerCase() as Hex, '77'.repeat(32) as Hex] as const;
    await refusedBefore(anOffer(...same, { company: 'acc_other' }), 'another-company');
    await refusedBefore(anOffer(...same, { label: drawCompanyLabel() }), 'another-company');
    await refusedBefore(anOffer(...same, { account: 'd0'.repeat(32) }), 'another-company');
    await refusedBefore(anOffer(...same, { expiresAt: Date.now() - 1_000 }), 'expired');
  });

  it("RED WHEN: a wallet already seated on this company takes a second seat, by its saved keys, by a leaf at the offer's rights or at all vaults, or as the founding seat", async () => {
    const all = MidnightCommitments.allVaults().toLowerCase() as Hex;
    const narrow = scopeOfRole('approver');
    const refusedWith = async (o: ReturnType<typeof anOffer>, chain: ChainNow, opts: Opts = {}) => {
      const err = await run(o, chain, opts).catch((e: unknown) => e);
      expect(err).toMatchObject({ words: { key: 'act.seat-invited.why.already-seated' } });
    };
    /* A leaf of its own seat 0 at the offer's rights, which are all vaults. */
    await refusedWith(anOffer(), { seats: [deesSeat(0, all).leaf] });
    /* A leaf of its own seat 2 at the narrower rights it is offered now. */
    await refusedWith(anOffer(DEES_ADDRESS, narrow), { seats: [deesSeat(2, narrow).leaf] });
    /* A leaf of its own seat 3 at all vaults, offered narrower rights now. */
    await refusedWith(anOffer(DEES_ADDRESS, narrow), { seats: [deesSeat(3, all).leaf] });
    /* The founding seat, held by this wallet's committee key. */
    const founding = '6f'.repeat(32);
    await refusedWith(anOffer(), { seats: [founding], founding, foundingCommittee: [deesSeat(0, all).walletKey] });
    /* A seat its saved keys already hold for this company, which the chain still holds. */
    const held = {
      signerId: 'sgn_old',
      signingSecret: '01'.repeat(32) as Hex,
      wrappingSecret: '02'.repeat(32) as Hex,
      blinding: '03'.repeat(32) as Hex,
      scope: all
    };
    const heldLeaf = storedSignerLeaf(
      { signingSecret: held.signingSecret, blinding: held.blinding, scope: held.scope },
      MidnightCommitments
    ).toLowerCase();
    await refusedWith(anOffer(), { seats: [heldLeaf] }, { held: { accounts: { [COMPANY]: held } } });
    /* A seat its saved keys hold with no scope, whose leaf this wallet cannot work out. */
    const { scope: _noScope, ...unscoped } = held;
    await refusedWith(anOffer(), {}, { held: { accounts: { [COMPANY]: unscoped } } });
    /* Nothing is kept, proved, sent or asked for. */
    const into = newSeen();
    const stopped = await run(anOffer(), { seats: [deesSeat(0, all).leaf] }, { into }).catch((e: unknown) => e);
    /* RED WHEN: a setup error that stops the run before the seat is read passes as the refusal this checks. */
    expect(stopped).toMatchObject({ words: { key: 'act.seat-invited.why.already-seated' } });
    expect([into.order, into.kept]).toEqual([[], { accounts: {} }]);
  });

  it("a wallet whose seat on this company the chain no longer holds takes the new seat, and keeps the removed seat's keys set aside, never written over", async () => {
    const all = MidnightCommitments.allVaults().toLowerCase() as Hex;
    const removed = {
      signerId: 'sgn_old',
      signingSecret: '01'.repeat(32) as Hex,
      wrappingSecret: '02'.repeat(32) as Hex,
      blinding: '03'.repeat(32) as Hex,
      scope: all
    };
    const leaf = storedSignerLeaf(removed, MidnightCommitments).toLowerCase();
    /* RED WHEN: a seat the chain no longer holds is set aside though the account recorded no retirement of it. */
    const unretired = await run(anOffer(), {}, { held: { accounts: { [COMPANY]: removed } } }).catch((e: unknown) => e);
    expect(unretired).toMatchObject({ words: { key: 'act.seat-invited.why.removal-not-filed' } });
    /* RED WHEN: another seat's retirement mark sets this seat aside. */
    const another = await run(
      anOffer(),
      { recorded: recordedFor('ab'.repeat(32)) },
      { held: { accounts: { [COMPANY]: removed } } }
    ).catch((e: unknown) => e);
    expect(another).toMatchObject({ words: { key: 'act.seat-invited.why.removal-not-filed' } });
    /* RED WHEN: a seat removed with no retirement, which the account marks empty, can never take a seat again. */
    const empty = await run(
      anOffer(),
      { recorded: recordedFor(leaf, null) },
      { held: { accounts: { [COMPANY]: removed } } }
    );
    expect(empty.kept.formerSeats).toEqual({
      [signingPublicKeyOf(removed.signingSecret).toLowerCase()]: { ...removed, accountId: COMPANY }
    });
    /* RED WHEN: a bar for a change of who is seated raised after the removal (3 now) refuses the rejoin. */
    const { kept, order } = await run(
      anOffer(),
      { seatBar: 3, recorded: recordedFor(leaf) },
      { held: { accounts: { [COMPANY]: removed } } }
    );
    /* RED WHEN: a wallet whose seat was removed can never take a seat on the company again, so a signer whose role changes is never seated again. */
    expect(kept.accounts[COMPANY]).toMatchObject({
      signerId: 'sgn_dee',
      signingSecret: toHex(seatKeysFor(dee, LABEL, 0).signingSecret),
      seat: 0
    });
    /* RED WHEN: the removed seat's keys are written over or dropped. */
    expect(kept.formerSeats).toEqual({
      [signingPublicKeyOf(removed.signingSecret).toLowerCase()]: { ...removed, accountId: COMPANY }
    });
    /* The removed seat is set aside before anything of the new seat is kept or proved. */
    expect(order).toEqual(['confirm', 'keep', 'keep', 'prove', 'sent', 'accept-signer', 'keep']);
  });

  it('a wallet whose seat the chain still holds is refused as already seated, whatever retirement of it the account recorded, and its saved keys are left as they were', async () => {
    const all = MidnightCommitments.allVaults().toLowerCase() as Hex;
    const held = {
      signerId: 'sgn_old',
      signingSecret: '01'.repeat(32) as Hex,
      wrappingSecret: '02'.repeat(32) as Hex,
      blinding: '03'.repeat(32) as Hex,
      scope: all
    };
    const heldLeaf = storedSignerLeaf(held, MidnightCommitments).toLowerCase();
    const into = newSeen();
    /* RED WHEN: a retirement mark for a seat the chain still holds sets that seat's keys aside, so a seated signer's wallet stops signing for it. */
    const err = await run(
      anOffer(),
      { seats: [heldLeaf], recorded: recordedFor(heldLeaf) },
      { held: { accounts: { [COMPANY]: held } }, into }
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ words: { key: 'act.seat-invited.why.already-seated' } });
    expect(into.kept).toEqual({ accounts: { [COMPANY]: held } });
  });

  it('RED WHEN: a seat taken up again proves another seat than the one the chain shows it took', async () => {
    const o = anOffer();
    const own = deesSeat(0, o.invite.scope);
    const { asked, kept } = await run(o, { seats: [own.leaf], took: own.leaf });
    const waiting = openFromInbox<PendingSignerPayload>(sealedWaitingOf(asked[0]), COMPANY, KEY);
    expect(waiting.signingPublicKey).toBe(signingPublicKeyOf(own.signingSecret).toLowerCase());
    expect(kept.accounts[COMPANY]).toMatchObject({ signingSecret: own.signingSecret, seat: 0 });
  });

  it('RED WHEN: a seat is proved when the page handed no saved keys to keep it in', async () => {
    const err = await run(anOffer(), {}, { keyring: false }).catch((e: unknown) => e);
    expect(err).toMatchObject({ words: { key: 'act.seat-invited.why.no-keys-to-keep' } });
  });

  it('RED WHEN: a request to be admitted the service already took, or failed on, refuses the act or loses the seat, or the step taken up again cannot finish', async () => {
    const o = anOffer();
    const own = deesSeat(0, o.invite.scope);
    /* The service filed the request and then failed: the act ends waiting for admission, with the seat kept. */
    const failed = await run(o, {}, { acceptAnswers: [{ status: 500, body: { error: 'the service failed' } }] });
    expect(failed.order).toEqual(['confirm', 'keep', 'prove', 'sent', 'accept-signer']);
    expect(failed.kept.accounts[COMPANY]).toBeUndefined();
    expect(Object.values(failed.kept.pendingSeats ?? {})).toEqual([
      expect.objectContaining({ accountId: COMPANY, signingSecret: own.signingSecret, seat: 0 })
    ]);
    /* The invitation reads used: the request was taken. The act ends waiting too, and keeps nothing else. */
    const used = await run(
      o,
      { seats: [own.leaf], took: own.leaf },
      { held: failed.kept, acceptAnswers: [{ status: 410, body: { refused: 'used', error: 'already accepted' } }] }
    );
    const { pins: usedPins, ...usedKept } = used.kept;
    expect(usedKept).toEqual(failed.kept);
    /* RED WHEN: a seat the chain holds, ending waiting for admission, leaves the company unpinned to the account the person confirmed. */
    expect(usedPins?.[LABEL]).toMatchObject({ account: ACCOUNT, from: 'invited' });
    /* RED WHEN: a seat kept before the person confirmed the company's fingerprint is pinned when it lands. */
    const unconfirmed = structuredClone(failed.kept);
    for (const p of Object.values(unconfirmed.pendingSeats ?? {})) delete p.joining?.confirmed;
    const neverAsked = await run(
      o,
      { seats: [own.leaf], took: own.leaf },
      { held: unconfirmed, acceptAnswers: [{ status: 201, body: { id: 'sgn_dee' } }] }
    );
    expect(neverAsked.kept.accounts[COMPANY]).toBeDefined();
    expect(neverAsked.kept.pins).toBeUndefined();
    /* A seat kept under the same key, confirmed for another account under this label (a look-alike's, or the real one's). */
    const confirmedElsewhere = structuredClone(failed.kept);
    for (const p of Object.values(confirmedElsewhere.pendingSeats ?? {}))
      if (p.joining) p.joining.account = 'f1'.repeat(32);
    const elsewhereSeated = await run(
      o,
      { seats: [own.leaf], took: own.leaf },
      { held: confirmedElsewhere, acceptAnswers: [{ status: 201, body: { id: 'sgn_dee' } }] }
    );
    /* RED WHEN: a seating on this account skips the fingerprint question because a seat under the same key was confirmed for another account. */
    expect(elsewhereSeated.order[0]).toBe('confirm');
    /* RED WHEN: a seat confirmed for one account is pinned on a reading of another account's seats. */
    expect(elsewhereSeated.kept.pins).toBeUndefined();
    /* A refusal that is not either still refuses, with its words. */
    const refused = await run(
      o,
      { seats: [own.leaf], took: own.leaf },
      { held: failed.kept, acceptAnswers: [{ status: 403, body: { refused: 'not-accepted', error: 'not this link' } }] }
    ).catch((e: unknown) => e);
    expect(refused).toMatchObject({ words: { key: 'act.seat-invited.why.not-asked' } });
    /* Taken up again after a reload, with the offer closed at the service: it asks from the seat it kept, the service
     * gives back the id it gave, and the seat is kept under it. */
    const again = await run(
      o,
      { seats: [own.leaf], took: own.leaf },
      { offerGone: true, held: failed.kept, acceptAnswers: [{ status: 201, body: { id: 'sgn_dee' } }] }
    );
    expect(again.built).toEqual([]);
    /* The seat is kept under the id given, then the company is pinned to the account the person confirmed. */
    expect(again.order).toEqual(['accept-signer', 'keep', 'keep']);
    expect(again.kept.pins?.[LABEL]).toMatchObject({ account: ACCOUNT, from: 'invited' });
    /* RED WHEN: a step taken up again with the seat already saved, and its pin not yet kept, ends without pinning it. */
    const { pins: _kept, ...savedUnpinned } = again.kept;
    const takenUpAgain = await run(o, { seats: [own.leaf], took: own.leaf }, { offerGone: true, held: savedUnpinned });
    expect(takenUpAgain.asked).toEqual([]);
    expect(takenUpAgain.kept.pins?.[LABEL]).toMatchObject({ account: ACCOUNT, from: 'invited' });
    const waiting = openFromInbox<PendingSignerPayload>(sealedWaitingOf(again.asked[0]), COMPANY, KEY);
    expect(waiting).toMatchObject({
      name: 'dee',
      role: 'approver',
      signingPublicKey: signingPublicKeyOf(own.signingSecret).toLowerCase()
    });
    expect(again.asked[0]!.acceptance).toBe(acceptanceProofOf(o.token));
    expect(again.kept.accounts[COMPANY]).toMatchObject({
      signerId: 'sgn_dee',
      signingSecret: own.signingSecret,
      seat: 0
    });
    expect(again.kept.pendingSeats).toEqual(failed.kept.pendingSeats);
    /* RED WHEN: a closed offer is opened when this wallet kept no seat for it, or kept it for another company's account. */
    const unkept = await run(o, { seats: [own.leaf], took: own.leaf }, { offerGone: true }).catch((e: unknown) => e);
    expect(unkept).toMatchObject({ words: { key: 'act.seat-invited.why.no-offer' } });
    const elsewhere = structuredClone(failed.kept);
    for (const p of Object.values(elsewhere.pendingSeats ?? {})) if (p.joining) p.joining.account = 'd0'.repeat(32);
    const another = await run(o, { seats: [own.leaf], took: own.leaf }, { offerGone: true, held: elsewhere }).catch(
      (e: unknown) => e
    );
    expect(another).toMatchObject({ words: { key: 'act.seat-invited.why.no-offer' } });
  });

  it("RED WHEN: an invitation the company withdrew is taken on the wallet's own path from the kept offer, though the service says it is withdrawn", async () => {
    const o = anOffer();
    const kept = await run(o, {}, { acceptAnswers: [{ status: 500, body: { error: 'the service failed' } }] });
    const resumed = newSeen();
    resumed.kept = kept.kept;
    await expect(run(o, { goneAround: true }, { into: resumed, offerGone: 'withdrawn' })).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.withdrawn-kept' }
    });
    /* Nothing was proved or sent. */
    expect(resumed.order).toEqual([]);
    expect(resumed.built).toEqual([]);
  });

  it('RED WHEN: an invitation taken back before this wallet kept any seat for it says nothing was sent', async () => {
    await expect(run(anOffer(), {}, { offerGone: 'withdrawn' })).rejects.toMatchObject({
      words: { key: 'act.seat-invited.why.withdrawn' }
    });
  });

  it('RED WHEN: an invitation closed by expiry or by use no longer resumes from the offer the wallet kept', async () => {
    const o = anOffer();
    const { leaf } = deesSeat(0, o.invite.scope);
    const kept = await run(o, {}, { acceptAnswers: [{ status: 500, body: { error: 'the service failed' } }] });
    for (const gone of ['expired', 'used'] as const) {
      const again = await run(
        o,
        { seats: [leaf], took: leaf },
        { offerGone: gone, held: structuredClone(kept.kept), acceptAnswers: [{ status: 201, body: { id: 'sgn_dee' } }] }
      );
      expect(again.built).toEqual([]);
      expect(again.kept.accounts[COMPANY]).toMatchObject({ signerId: 'sgn_dee', seat: 0 });
    }
  });

  it("RED WHEN: a seat number whose leaf or key the company's directory already names is chosen again, or a directory that cannot be asked is picked past", async () => {
    const o = anOffer();
    const zero = deesSeat(0, o.invite.scope);
    const atAll = deesSeat(0, MidnightCommitments.allVaults().toLowerCase() as Hex);
    const keyOf = (n: number) => signingPublicKeyOf(deesSeat(n, o.invite.scope).signingSecret).toLowerCase();
    const seatTaken = async (named: Opts['named']) => (await run(o, {}, { named })).built[0]!.material.signingSecret;
    expect(await seatTaken(undefined)).toBe(zero.signingSecret);
    /* RED WHEN: a retired or claimed seat's leaf, at the invitation's rights or at all vaults, or its key, does not move the wallet to the next number. */
    expect(await seatTaken({ leaves: [zero.leaf] })).toBe(deesSeat(1, o.invite.scope).signingSecret);
    expect(await seatTaken({ leaves: [atAll.leaf] })).toBe(deesSeat(1, o.invite.scope).signingSecret);
    expect(await seatTaken({ keys: [keyOf(0)] })).toBe(deesSeat(1, o.invite.scope).signingSecret);
    expect(await seatTaken({ leaves: [zero.leaf], keys: [keyOf(1)] })).toBe(deesSeat(2, o.invite.scope).signingSecret);
    /* The question carries the proof and at most the seat numbers the wallet tries, and no secret. */
    const seen = newSeen();
    await run(o, {}, { into: seen });
    expect(seen.namedAsked).toHaveLength(1);
    const asked = namedAskOf(seen.namedAsked[0]);
    expect(asked.acceptance).toBe(acceptanceProofOf(o.token));
    expect(asked.leaves.length).toBeLessThanOrEqual(128);
    expect(asked.keys).toHaveLength(64);
    expect(asked.leaves).toContain(zero.leaf);
    expect(JSON.stringify(asked)).not.toContain(zero.signingSecret);
    /* RED WHEN: an answer that is an error, a refusal or no answer is taken as nothing named, and a seat is picked blind; or a closed invitation is told to try again. */
    const refusals = [
      ['error', 'no-slots'],
      ['unreadable', 'no-slots'],
      ['refused', 'withdrawn'],
      ['used', 'used'],
      ['expired', 'expired']
    ] as const;
    for (const [named, key] of refusals) {
      const blind = newSeen();
      await expect(run(o, {}, { into: blind, named })).rejects.toMatchObject({
        words: { key: `act.seat-invited.why.${key}` }
      });
      expect(blind.built).toEqual([]);
    }
  });

  it('RED WHEN: the screen says nothing else reaches the page though the public keys of the seats this wallet could take, and the seat taken, do', async () => {
    expect(WORDS['act.seat-invited.shown.nothing-else']).toMatch(/in the clear, the public keys/u);
    expect(WORDS['act.seat-invited.shown.nothing-else']).toMatch(/the seat it takes/u);
  });

  it('RED WHEN: the request to be admitted does not name the seat the wallet took, so it cannot be filed after the invitation expires', async () => {
    const o = anOffer();
    const { asked } = await run(o);
    expect(asked[0]!.leaf).toBe(deesSeat(0, o.invite.scope).leaf);
  });

  it('RED WHEN: a seat kept for an invitation that never landed takes its number, so the next invitation at other rights cannot be taken', async () => {
    const narrow = scopeOfRole('approver');
    const one = anOffer(DEES_ADDRESS, narrow, '71'.repeat(32) as Hex);
    /* Invitation one is proved and sent at a narrower scope, and the network never shows it. */
    const into = newSeen();
    await run(
      one,
      {},
      { into, acceptAnswers: [{ status: 410, body: { refused: 'expired', error: 'expired' } }] }
    ).catch(() => undefined);
    expect(Object.values(into.kept.pendingSeats ?? {})).toEqual([expect.objectContaining({ seat: 0, scope: narrow })]);
    /* Invitation two, another proposal at all vaults, with the same saved keys: it takes the next number. */
    const two = anOffer(DEES_ADDRESS, MidnightCommitments.allVaults().toLowerCase() as Hex, '72'.repeat(32) as Hex);
    const taken = await run(two, {}, { held: into.kept });
    expect(taken.built[0]!.material.signingSecret).toBe(deesSeat(1, two.invite.scope).signingSecret);
    expect(taken.kept.accounts[COMPANY]).toMatchObject({ seat: 1 });
    expect(Object.keys(taken.kept.pendingSeats ?? {})).toHaveLength(2);
  });

  it('RED WHEN: a seat kept for an earlier invitation nobody took outlives the next seat taken on the company, or goes while its offer may still be used', async () => {
    const ends = Date.now() + 3_600_000;
    const one = anOffer(DEES_ADDRESS, scopeOfRole('approver'), '71'.repeat(32) as Hex, { expiresAt: ends });
    const into = newSeen();
    await run(one, {}, { into, acceptAnswers: [{ status: 410, body: { refused: 'expired' } }] }).catch(() => undefined);
    const earlier = deesSeat(0, one.invite.scope).signingSecret;
    const secretsKept = (k: Keyring) => Object.values(k.pendingSeats ?? {}).map((p) => p.signingSecret);
    expect(secretsKept(into.kept)).toEqual([earlier]);
    const next = () => anOffer(DEES_ADDRESS, one.invite.scope, '72'.repeat(32) as Hex);
    const soon = await run(next(), { seats: ['a1'.repeat(32)] }, { held: into.kept });
    expect(secretsKept(soon.kept)).toContain(earlier);
    expect(soon.order).not.toContain('let go');
    const inNineDays = ends + 9 * 86_400_000;
    vi.useFakeTimers({ toFake: ['Date'], now: inNineDays });
    const later = await run(next(), { seats: ['a1'.repeat(32)], time: inNineDays }, { held: into.kept });
    expect(secretsKept(later.kept)).toEqual([deesSeat(1, one.invite.scope).signingSecret]);
    expect(later.kept.accounts[COMPANY]).toMatchObject({ seat: 1 });
    expect(later.order.at(-1)).toBe('let go');
  });

  it('RED WHEN: one wallet lifetime takes a second invitation with what it opened and chose for the first', async () => {
    const action = seatInvitedAction(reachNow());
    const a = anOffer();
    const first = await run(a, {}, { action });
    const b = anOffer(DEES_ADDRESS, MidnightCommitments.allVaults().toLowerCase() as Hex, '72'.repeat(32) as Hex);
    /* The second invitation, on a wallet whose saved keys hold no seat here (another device's, say), with the same action. */
    const second = await run(b, {}, { action });
    expect(first.built[0]!.proposal).toBe(a.proposal);
    expect(second.built[0]!.proposal).toBe(b.proposal);
    expect(second.built[0]!.material.scope).toBe(b.invite.scope);
    expect(second.asked[0]!.acceptance).toBe(acceptanceProofOf(b.token));
  });

  it('RED WHEN: a step taken up again before the chain shows its seat proves another seat than the one it kept', async () => {
    const o = anOffer();
    const into = newSeen();
    await run(o, {}, { into });
    const kept = into.kept;
    const again = await run(o, {}, { held: { accounts: {}, pendingSeats: kept.pendingSeats } });
    expect(again.built[0]!.material.signingSecret).toBe(toHex(seatKeysFor(dee, LABEL, 0).signingSecret));
    expect(again.kept.pendingSeats).toEqual(kept.pendingSeats);
  });

  it("RED WHEN: the coin key's hex is not watched, so a message carrying it could cross to the page", async () => {
    forgetWatched();
    const { built } = await run(anOffer());
    expect(carriesASecret({ any: built[0]!.invite.coinSecretKey })).toBe(true);
    forgetWatched();
  });
});
