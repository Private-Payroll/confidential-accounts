/* A signer invited by address joins through each wallet's own acts, in order, each taking what the one before it left; every wallet then believes the new signer seated. */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { x25519 } from '@noble/curves/ed25519.js';
import express from 'express';
import { IDBFactory } from 'fake-indexeddb';
import { addressFor } from 'midnight-identity';
import { type Identity, identityFromSecret, type newSecret } from 'midnight-identity/keys/derivation';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import type * as SeatKeys from 'midnight-identity/profile/seat-keys';
import { seatKeysFor } from 'midnight-identity/profile/seat-keys';
import { checkShieldedAddress } from 'midnight-identity/wallet/address-shape';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { pureCircuits } from '../../../../contracts/managed/contract/index.js';
import type { Keyring } from '../../../../packages/web-shared/src/keyring-blob.js';
import type {
  InvitedSeatOnTheWire,
  VaultBuilderClient
} from '../../../../packages/web-shared/src/vault-worker-client.js';
import { fromHex, type Hex, signingPublicKeyOf, toHex, unwrapKey, wrapKey } from '../../../../src/core/crypto.js';
import {
  acceptanceProofOf,
  invitationIdOf,
  invitationLink,
  openOffer,
  type SignerOffer,
  tokenOfLink
} from '../../../../src/core/invitation.js';
import { addSignerByAddressIn } from '../../../../src/core/proposal-filing.js';
import { seatBlinding } from '../../../../src/core/seat-opening.js';
import { storedSignerLeaf } from '../../../../src/core/signer-leaf.js';
import type { SealedProposal } from '../../../../src/core/types.js';
import { MidnightCommitments } from '../../../../src/midnight/commitments.js';
import {
  openNonceSecrets,
  recordsKeypairFrom,
  startNonceSecret
} from '../../../../src/midnight/company-nonce-secret.js';
import { theNetwork } from '../../../../src/midnight/network.js';
import { sealingKeyPairOf } from '../../../../src/midnight/on-chain-seal.js';
import type { SealedPool } from '../../../../src/midnight/vault-pool.js';
import {
  acmeChain,
  acmeReads,
  mountTheVaultRecords,
  ORIGIN,
  vaultStoreOf
} from '../../../../src/server/a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  BO,
  chains,
  CO,
  committeeKeyOfLeaf,
  companyNow,
  deviceOf,
  directoryOf,
  events,
  keptNow,
  KEY,
  LABEL,
  type Seat,
  sendAs,
  theChain,
  theInviteeTakesTheSeatHere
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { bodyField, bodyString } from '../../../../src/testing/answer-body.js';
import { anchorFunctions, anchorSentInATest } from '../../../../src/testing/record-tree-double.js';
import { ownCopyOpenerFor } from '../keyring/own-copy-opener.js';
import { approveProposalAction } from './approve-proposal.js';
import type { CompanyChain } from './company-reach.js';
import { companyKeyOf, companyReachFor, keptReach } from './company-reach.js';
import { type ActionDefinition, type StepContext, StepRefused, type Words } from './definition.js';
import { inviteAction } from './invite.js';
/* No removal is carried out in these tests: the hook that changes the vault secrets after one is never reached. */
const AFTER_A_REMOVAL = {
  afterCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  },
  beforeCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  }
};
import { rightsOfRole, scopeOfRole } from '../../../../src/core/seat-rights.js';
import { portOf } from '../../../../src/testing/port-of.js';
import { admitSignerAction } from './admit-signer.js';
import { giveVaultKeysAction } from './give-vault-keys.js';
import { seatInvitedAction } from './seat-invited.js';
import { madeByTheWords, pinnedIn } from './seats-the-words-make.test-support.js';
import { stepOverItsCall } from './step-views.test-support.js';
import { rebuildDoorsIn, upkeepSteps } from './upkeep.js';

/* Each seated wallet's words make the company's seat it holds. */
vi.mock('midnight-identity/profile/seat-keys', async (real) => {
  const { seatKeysAsSeated } = await import('./seats-the-words-make.test-support.js');
  const { committeeKeyFor: keyFor } = await import('midnight-identity/profile/committee-key');
  return seatKeysAsSeated(await real<typeof SeatKeys>(), keyFor);
});

aCompanyWhoseSignersChange();

const NETWORK = theNetwork();
const VAULT = 'fb'.repeat(32);
const VAULTS = [VAULT, 'fc'.repeat(32)] as const;
/* Dee is invited as an approver, so her seat carries an approver's rights on every vault. */
const APPROVER = scopeOfRole('approver');
const why = (key: string) => ({ key });

/* ---- the wallets: each person's own keys, their saved keys and the company their wallet pinned ---- */

interface Wallet {
  readonly person: string;
  readonly identity: Identity;
  readonly secret: ReturnType<typeof newSecret>;
  kept: Keyring;
}
const walletWith = (person: string, fill: number, kept: Keyring = { accounts: {} }): Wallet => {
  const secret = new Uint8Array(32).fill(fill) as ReturnType<typeof newSecret>;
  return { person, identity: identityFromSecret(secret), secret, kept };
};
const wrappingPublicKeyOf = (secret: Hex): Hex => toHex(x25519.getPublicKey(fromHex(secret))) as Hex;
/* A seated signer's saved keys for the company, at the seat the company already holds, which their words make, with the company pinned. */
const seatedWallet = (s: Seat, wrappingFill: number): Wallet => {
  const w = walletWith(
    s.person,
    s.n,
    pinnedIn(
      {
        accounts: {
          [CO]: {
            signerId: `sgn_${s.person}`,
            signingSecret: s.signingSecret as Hex,
            wrappingSecret: toHex(new Uint8Array(32).fill(wrappingFill)) as Hex,
            blinding: s.opening.blinding as Hex,
            scope: s.opening.scope as Hex,
            opening: s.opening
          }
        }
      },
      LABEL,
      ADDRESS,
      s === ADA ? 'created' : 'invited'
    )
  );
  madeByTheWords(w.identity, LABEL, s.signingSecret);
  return w;
};
const ada = seatedWallet(ADA, 41);
const bo = seatedWallet(BO, 42);
const dee = walletWith('dee', 81);
const DEES_ADDRESS = addressFor(dee.identity.moneyAt(0).zswap, NETWORK).bech32;
const DEES_COIN_KEY = String(checkShieldedAddress(DEES_ADDRESS, NETWORK).coinPublicKey).toLowerCase() as Hex;
const coinSecretOf = (w: Wallet): Hex => {
  const keys = ZswapSecretKeys.fromSeed(w.identity.moneyAt(0).zswap);
  const raw = keys.coinSecretKey.yesIKnowTheSecurityImplicationsOfThis_serialize();
  return toHex(raw.slice(raw.length - 32)) as Hex;
};
/* A second person, invited by the raising seat once the company asks one approval to add a signer. */
const eve = walletWith('eve', 82);
const EVES_ADDRESS = addressFor(eve.identity.moneyAt(0).zswap, NETWORK).bech32;
/* A third person, invited with a new threshold, and a fourth, invited at one no seats could meet. */
const fay = walletWith('fay', 83);
const FAYS_ADDRESS = addressFor(fay.identity.moneyAt(0).zswap, NETWORK).bech32;
const GILS_ADDRESS = addressFor(walletWith('gil', 84).identity.moneyAt(0).zswap, NETWORK).bech32;
const coinKeyOf = (w: Wallet): Hex =>
  String(
    checkShieldedAddress(addressFor(w.identity.moneyAt(0).zswap, NETWORK).bech32, NETWORK).coinPublicKey
  ).toLowerCase() as Hex;
/* Dee's own seat n for the company at `scope`, as only her wallet can make it. */
const deesSeat = (n: number, scope: Hex) => {
  const keys = seatKeysFor(dee.identity, LABEL, n);
  const walletKey = {
    tag: 'schnorr' as const,
    value: String(committeeKeyFor(dee.identity, LABEL).value).toLowerCase()
  };
  const signingSecret = toHex(keys.signingSecret).toLowerCase() as Hex;
  const blinding = String(seatBlinding(walletKey, toHex(keys.salt))).toLowerCase() as Hex;
  return {
    signingSecret,
    leaf: storedSignerLeaf({ signingSecret, blinding, scope }, MidnightCommitments).toLowerCase() as Hex,
    walletKey
  };
};

/* Each seat's sealing key, published on the account as its wallet takes the seat: every seat here is its wallet's seat 0. */
const sealingKeyOf = (w: Wallet): Hex =>
  toHex(sealingKeyPairOf(seatKeysFor(w.identity, LABEL, 0).sealingSeed).publicKey).toLowerCase() as Hex;
const published = new Map<string, Wallet>([
  [ADA.seat.toLowerCase(), ada],
  [BO.seat.toLowerCase(), bo]
]);
/* How a wallet's seat at `leaf` opens a vault's record: with the opener of its own copies, which only that wallet holds. */
const openerOf = (w: Wallet, leaf: string) => ({
  seat: leaf.toLowerCase() as Hex,
  open: ownCopyOpenerFor(w.identity, LABEL, 0, leaf.toLowerCase() as Hex)
});

/* ---- the chain, as the company's other tests stand it in, read through the wallet's own reach ---- */

const chain: CompanyChain = {
  holders: async () => ({ ...(await acmeReads.holders()), adoptedVaults: [...VAULTS] }),
  callState: async () => ({ blockHash: 'b', accountState: acmeChain.head(), parameters: 'PP' }),
  roles: async (_a, _l, keys) => keys.map((key) => ({ key, value: null })),
  indexer: { indexerUri: 'https://indexer.example', indexerWsUri: 'wss://indexer.example' }
};

/* What the invitee's proof hands the chain, checked as the account checks it: the coin key of the address, the proposal its terms make, and the seat its material makes. */
const { identityOfAChange } = await import('../../../../packages/web-shared/src/governed-call-builder.js');
const seatsProved: InvitedSeatOnTheWire[] = [];
const seatProofOf = async (input: InvitedSeatOnTheWire): Promise<string> => {
  seatsProved.push(input);
  const invitee = [dee, eve, fay].find(
    (w) => coinSecretOf(w).toLowerCase() === input.invite.coinSecretKey.toLowerCase()
  );
  if (invitee === undefined) throw new Error('the proof was built with a coin key the address does not hold');
  const address = MidnightCommitments.inviteAddressOf(
    coinKeyOf(invitee),
    input.invite.addressSalt as Hex
  ).toLowerCase();
  const scope = input.material.scope.toLowerCase();
  const threshold = input.newThreshold === '0' ? undefined : input.newThreshold;
  const made = identityOfAChange(
    { accountPure: pureCircuits },
    { kind: 'add-signer', address, scope, ...(threshold === undefined ? {} : { threshold }) },
    input.proposalSalt
  );
  if (String(made.chainId).toLowerCase() !== input.proposal.toLowerCase())
    throw new Error('the proposal named is not the one this address, rights, threshold and salt make');
  const leaf = storedSignerLeaf(input.material, MidnightCommitments).toLowerCase();
  committeeKeyOfLeaf.set(leaf, committeeKeyFor(invitee.identity, LABEL));
  published.set(leaf, invitee);
  return Buffer.from(
    JSON.stringify({
      proposal: input.proposal,
      address,
      leaf,
      threshold: input.newThreshold,
      coinPublicKey: coinKeyOf(invitee),
      addressSalt: input.invite.addressSalt
    })
  ).toString('base64');
};

/* The leaf each seated signer's saved keys stand for; any other seat's leaf is the one its own material makes. */
const SEATED = new Map<string, string>([
  [ADA.signingSecret.toLowerCase(), ADA.seat],
  [BO.signingSecret.toLowerCase(), BO.seat]
]);
const builderOf = (s: Seat | null): VaultBuilderClient =>
  aWorkerAnswering({
    ...(s === null ? {} : deviceOf(s).builder),
    ...anchorFunctions,
    anchor: anchorSentInATest,
    ownSeat: async (m: { signingSecret: string; blinding: string; scope: string }) =>
      SEATED.get(m.signingSecret.toLowerCase()) ?? storedSignerLeaf(m, MidnightCommitments).toLowerCase(),
    anchorsOnChain: async () => acmeChain.read(),
    invitedSeats: async ({ proposals }: { proposals: readonly string[] }) => acmeReads.invitedSeats(proposals),
    proposalIdentity: acmeReads.proposalIdentity,
    /* The wallet asks with its own seat's signing secret; the test's chain names each approval by the seat's leaf. */
    roundsOnChain: async ({ chainIds, seat }: { chainIds: readonly string[]; seat?: string }) =>
      theChain(chainIds, seat === undefined ? undefined : (SEATED.get(seat.toLowerCase()) ?? s?.seat)),
    companyWide: async () => toHex(pureCircuits.companyWide()).toLowerCase(),
    /* No run is open on the test's chain, so no removal has outrun one. */
    runsOutrun: async () => ({}),
    vouchedRunIdentity: async () => null,
    seatInvited: seatProofOf,
    chainAtOneBlock: async () => ({
      blockHash: 'b',
      vaultState: '',
      zswapState: '',
      parameters: 'PP',
      accountState: acmeChain.head(),
      account: ADDRESS
    }),
    sealingKeys: async (_state: string, seats: readonly string[]) =>
      seats.map((seat) => {
        const w = published.get(seat.toLowerCase());
        return w === undefined ? null : sealingKeyOf(w);
      })
  });

/* ---- the page: it carries each ask to the service, and hands a proven transaction to the chain ---- */

let vaultBase = '';
const seatsSent: { path: string; acceptance: string }[] = [];
const callAs =
  (person: string) =>
  async (method: 'GET' | 'PUT' | 'POST', path: string, body?: string): Promise<{ status: number; body: unknown }> => {
    if (method === 'POST' && /^\/api\/invites\/[^/]+\/seat$/u.test(path)) {
      const ask: unknown = JSON.parse(body!);
      const acceptance = bodyString(ask, 'acceptance');
      seatsSent.push({ path, acceptance });
      const proof: unknown = JSON.parse(Buffer.from(bodyString(ask, 'tx'), 'base64').toString('utf8'));
      const threshold = bodyString(proof, 'threshold');
      try {
        theInviteeTakesTheSeatHere(
          bodyString(proof, 'proposal'),
          { coinPublicKey: bodyString(proof, 'coinPublicKey'), addressSalt: bodyString(proof, 'addressSalt') },
          bodyString(proof, 'leaf')
        );
      } catch (e) {
        return { status: 409, body: { error: e instanceof Error ? e.message : String(e) } };
      }
      /* The account writes the threshold the invitation sets once the seat is taken, and the seat bar is never below it. */
      if (threshold !== '0') {
        const h = chains.get(CO)!;
        chains.set(CO, { ...h, approvals: Number(threshold), seatBar: Math.max(h.seatBar, Number(threshold)) });
      }
      return { status: 200, body: { sent: true } };
    }
    if (method === 'POST' && path === `/api/accounts/${CO}/proven`) {
      const move: unknown = JSON.parse(bodyString(JSON.parse(body!), 'tx'));
      const held = bodyField(move, 'held');
      const approvals = bodyField(held, 'approvals');
      const signerRoot = bodyString(held, 'signerRoot');
      if (typeof approvals !== 'number') throw new Error('the anchor call names no approvals');
      try {
        acmeChain.move(
          bodyString(move, 'previous'),
          bodyString(move, 'batch'),
          { approvals, signerRoot },
          bodyString(move, 'tag')
        );
      } catch (e) {
        return { status: 409, body: { error: e instanceof Error ? e.message : String(e) } };
      }
      events.push('anchored');
      return { status: 200, body: {} };
    }
    /* The vault records, one by one or many in one read, are the vault service's. */
    if (
      /^\/api\/accounts\/[^/]+\/vaults\/[^/]+\/records\//u.test(path) ||
      /^\/api\/accounts\/[^/]+\/vault-records\/read$/u.test(path)
    ) {
      const r = await fetch(vaultBase + path, {
        method,
        ...(body === undefined ? {} : { body }),
        headers: { 'content-type': 'application/json', 'x-test-person': person }
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }
    return sendAs(person)(path, { method, ...(body === undefined ? {} : { body }) });
  };

/* Each wallet keeps its own database, as its browser does; the acts run one after another, so the one in place is the acting wallet's. */
const databases = new Map<string, IDBFactory>();
const inItsOwnBrowser = (w: Wallet): void => {
  if (!databases.has(w.person)) databases.set(w.person, new IDBFactory());
  (globalThis as { indexedDB?: IDBFactory }).indexedDB = databases.get(w.person);
};
/* The links the inviting wallets showed in their own windows, as the person inviting copies them to send. */
const linksShown: string[] = [];
/** The token of the last link a wallet showed: what the invitee's wallet is handed when they open the link sent to them. */
const tokenShown = (): string => tokenOfLink(linksShown.at(-1) ?? '') ?? '';
/** A door the wallet's acts in joining a signer never use. */
const notUsedWhenJoining = (what: string) => (): never => {
  throw new Error(`nothing in joining a signer asks the wallet to ${what}`);
};
const ctxOf = (
  w: Wallet,
  intent: ActIntent,
  step: number,
  steps: number,
  told: Record<string, string | number>
): StepContext => (
  inItsOwnBrowser(w),
  stepOverItsCall({
    intent,
    asker: { origin: ORIGIN, name: 'Payroll', rdns: 'example.payroll' },
    person: w.person,
    held: {
      identity: w.identity,
      secret: w.secret,
      account: 0,
      wallet: { drewTheLabel: () => false }
    },
    at: { step, steps },
    signal: new AbortController().signal,
    relay: async () => {
      throw new Error('nothing in joining a signer is relayed by the page');
    },
    call: callAs(w.person),
    tell: (o: Readonly<Record<string, string | number>>) => {
      Object.assign(told, o);
    },
    show: (words: Words) => {
      const link = words.values?.['link'];
      if (typeof link === 'string') linksShown.push(link);
    },
    /* The one Confirm in joining a signer: the new signer compares the company's fingerprint before their seat is kept, and it matches. */
    confirm: async (lines: readonly Words[]) => {
      if (lines[0]?.key !== 'act.seat-invited.confirm.fingerprint')
        throw new Error('nothing else in joining a signer waits on a Confirm in the window');
    },
    releaseReadKeys: () => {
      throw new Error('nothing in joining a signer hands a page read keys');
    },
    sentByTheWallet: () => {
      /* The run counts these for the window's end; these acts end in the test. */
    },
    seenOnTheChain: () => {
      /* The run counts these for the window's end; these acts end in the test. */
    },
    keyring: {
      open: () => ({
        read: () => w.kept,
        metadata: notUsedWhenJoining('read the metadata of the keys'),
        seal: notUsedWhenJoining('seal the keys itself'),
        letGo: notUsedWhenJoining('let the keys go')
      }),
      keep: async (change: (k: Keyring) => Keyring) => {
        w.kept = change(w.kept);
      }
    }
  })
);

/** The signer offer the inviting wallet kept under `id`. */
const signerOfferKept = (id: string): SignerOffer => {
  const offered = ada.kept.seatInvitationsKept?.[id]?.offer.offer.for;
  if (offered?.kind !== 'signer') throw new Error('the wallet kept no signer offer under this invitation');
  return offered;
};

/* Runs every step of the act as the wallet runs it, one after the other, and gives back what the act told the page. */
const run = async (
  def: ActionDefinition,
  w: Wallet,
  name: ActIntent['name'],
  fields: Record<string, string>
): Promise<Record<string, string | number>> => {
  const intent: ActIntent = { name, fields };
  const told: Record<string, string | number> = {};
  const refused = await def.check(intent, ctxOf(w, intent, 0, 0, told).held);
  if (refused !== null) throw new Error(`the ${name} act refused before it ran: ${refused.key}`);
  const steps = def.steps(intent);
  for (const [i, s] of steps.entries()) {
    if (s.notNeeded?.(told) === true) continue;
    try {
      await s.run(ctxOf(w, intent, i + 1, steps.length, told));
    } catch (e) {
      if (e instanceof StepRefused)
        throw new Error(
          `the ${name} act stopped at step ${i + 1}: ${e.words.key} ${JSON.stringify(e.words.values ?? {})}`,
          { cause: e }
        );
      throw e;
    }
  }
  return told;
};

const COMMITMENTS = async () => MidnightCommitments;
const NO_PAUSE = async () => undefined;
const ACTS = {
  invite: inviteAction({
    chain: () => chain,
    builder: () => builderOf(ADA),
    now: () => Date.now(),
    pause: NO_PAUSE,
    network: NETWORK,
    commitments: COMMITMENTS,
    waitMs: 40,
    everyMs: 1
  }),
  approve: approveProposalAction({
    chain: () => chain,
    builder: () => builderOf(BO),
    pause: NO_PAUSE,
    now: () => Date.now(),
    secrets: () => {
      throw new Error('approving a signer reads no vault secret');
    },
    commitments: COMMITMENTS,
    waitMs: 40,
    everyMs: 1,
    ...AFTER_A_REMOVAL
  }),
  seat: seatInvitedAction({
    chain: () => chain,
    builder: () => builderOf(null),
    network: NETWORK,
    commitments: COMMITMENTS,
    retiredSeatKeyOf: async () => pureCircuits.retiredSeatKeyOf
  }),
  admit: admitSignerAction({
    chain: () => chain,
    builder: () => builderOf(BO),
    pause: NO_PAUSE,
    commitments: COMMITMENTS
  }),
  approveByTheRaiser: approveProposalAction({
    chain: () => chain,
    builder: () => builderOf(ADA),
    pause: NO_PAUSE,
    now: () => Date.now(),
    secrets: () => {
      throw new Error('approving a signer reads no vault secret');
    },
    commitments: COMMITMENTS,
    waitMs: 40,
    everyMs: 1,
    ...AFTER_A_REMOVAL
  }),
  admitByTheRaiser: admitSignerAction({
    chain: () => chain,
    builder: () => builderOf(ADA),
    pause: NO_PAUSE,
    commitments: COMMITMENTS
  }),
  give: giveVaultKeysAction({ chain: () => chain, builder: () => builderOf(null), now: () => Date.now() })
};
const companyFields = { record: CO, company: LABEL, account: ADDRESS as string };

/* The company's key as each wallet derives it for this company, which the records keys its seats attest are made from. */
const companyKeyHeldBy = (w: Wallet): Hex =>
  companyKeyOf(
    {
      held: { identity: w.identity, secret: w.secret },
      asker: { origin: ORIGIN, name: 'Payroll', rdns: 'example.payroll' }
    },
    LABEL,
    ADDRESS
  );

let vaultServer: ReturnType<express.Express['listen']>;
beforeAll(async () => {
  /* The service holds the company's viewing key wrapped to each seated signer's saved wrapping key. */
  const account = (await keptNow.at(CO).read((reads) => reads.getAccount()))!;
  await keptNow.account({
    ...account,
    wrappedKeys: [ada, bo].map((w) => ({
      signerId: w.kept.accounts[CO]!.signerId,
      ...wrapKey(KEY, wrappingPublicKeyOf(w.kept.accounts[CO]!.wrappingSecret))
    }))
  });
  /* The vault records are the service's own routes over the company's in-memory store. */
  const app = express();
  mountTheVaultRecords(app);
  await new Promise<void>((resolve) => {
    vaultServer = app.listen(0, '127.0.0.1', () => resolve());
  });
  vaultBase = `http://127.0.0.1:${portOf(vaultServer)}`;
  /* The company holds each vault, as its chain does, so the service's own check of a vault finds it. */
  for (const [at, vault] of VAULTS.entries())
    await keptNow.at(CO).write((ops) =>
      ops.putCompanyVault(
        {
          accountId: CO,
          vault,
          deployedAt: `2026-10-01T00:00:0${at}.000Z`,
          deployRef: `ref${at}`,
          intended: { committee: [], threshold: 1 },
          bornHeld: true
        },
        0
      )
    );
  /* Each vault's nonce secret, filed by the inviting seat's wallet and sealed to its own seat's key alone. */
  const intent: ActIntent = { name: 'invite', fields: companyFields };
  const ctx = ctxOf(ada, intent, 1, 1, {});
  const r = await keptReach((c) => companyReachFor(c, chain, builderOf(ADA), why)).at(ctx);
  const doors = rebuildDoorsIn(ctx, r, {});
  for (const v of VAULTS)
    await doors
      .records('nonce-secret')
      .put(v, startNonceSecret(v, [{ seat: ADA.seat as Hex, sealingKey: fromHex(sealingKeyOf(ada)) }]));
}, 120_000);
afterAll(
  () =>
    new Promise<void>((resolve) => {
      delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
      vaultServer.close(() => resolve());
    })
);

const hexOf = (x: string | Uint8Array): string => (typeof x === 'string' ? x : toHex(x)).toLowerCase();
/* The records key a wallet attests for this company: the public half of the key its company key makes. */
const recordsKeyOf = (w: Wallet): string => hexOf(recordsKeypairFrom(fromHex(companyKeyHeldBy(w))).publicKey);

/* Each act proves on the wallet's own worker, more than once for a raise, an approval or a seat; two minutes keep a slow proof from reading as a hang. */
const PROVES = { timeout: 120_000 };

describe(
  'A SIGNER INVITED BY ADDRESS JOINS THROUGH EACH WALLET ACT, EACH TAKING WHAT THE ONE BEFORE IT LEFT',
  PROVES,
  () => {
    let TOKEN = '';
    let ID = '';
    let offer: SignerOffer;
    let inviter: unknown;
    let proposal: SealedProposal;
    let signerId: string;
    let leaf: Hex;

    it("the inviting seat's wallet invites a signer by address and raises the proposal its kept invitation names", async () => {
      const told = await run(ACTS.invite, ada, 'invite', {
        ...companyFields,
        kind: 'signer',
        personName: 'dee',
        role: 'approver',
        address: DEES_ADDRESS
      });
      expect(told.state).toBe('filed');
      TOKEN = tokenShown();
      ID = invitationIdOf(TOKEN);
      /* RED WHEN: the inviting wallet shows no link for the page that asked, made from the token it made, or tells the page that token. */
      expect(linksShown.at(-1)).toBe(invitationLink(ORIGIN, TOKEN));
      expect(JSON.stringify(told)).not.toContain(TOKEN);
      const kept = ada.kept.seatInvitationsKept?.[ID];
      expect(kept).toBeDefined();
      offer = signerOfferKept(ID);
      inviter = kept!.offer.offer.inviter;
      proposal = (await keptNow.at(CO).read((reads) => reads.listProposals())).find(
        (p) => String(p.chainId).toLowerCase() === offer.invited.terms.proposal!.toLowerCase()
      )!;
      /* RED WHEN: the proposal raised is not the one the invitation names. */
      expect(proposal).toBeDefined();
      /* RED WHEN: the offer the link opens is not the one the inviting wallet kept. */
      const served = await sendAs(null)(`/api/invites/${ID}/offer`, { method: 'GET' });
      const sealedOffer = bodyField(served.body, 'offer');
      const sealed = {
        iv: bodyString(sealedOffer, 'iv'),
        tag: bodyString(sealedOffer, 'tag'),
        body: bodyString(sealedOffer, 'body')
      };
      expect(openOffer(sealed, TOKEN).offer.for).toEqual(offer);
      /* RED WHEN: the invitation commits to an address the invitee's coin key does not make, or names other rights or another role. */
      expect(offer.invited.terms.invite!.address.toLowerCase()).toBe(
        MidnightCommitments.inviteAddressOf(DEES_COIN_KEY, offer.invited.terms.invite!.salt).toLowerCase()
      );
      expect(offer.invited.terms.invite!.scope.toLowerCase()).toBe(APPROVER);
      expect(offer.invited.terms.role).toBe('approver');
      /* RED WHEN: the offer carries an inviting entry for another seat than the one that invited. */
      expect((kept!.offer.offer.inviter as { statement: { seat: string } }).statement.seat).toBe(ADA.seat);
      expect(events).toContain('chain propose');
    });

    /* RED WHEN: the raising seat's own approval, which its raise already counted, is sent again or told as given, or refused as the wallet not approving. */
    it("the raising seat's own approval is refused as already counted, and nothing is sent", async () => {
      const shown = addSignerByAddressIn(proposal, CO, KEY)!;
      const before = events.length;
      await expect(
        run(ACTS.approveByTheRaiser, ada, 'approve-proposal', {
          ...companyFields,
          proposal: proposal.id,
          kind: 'add-signer',
          personName: 'dee',
          role: shown.invited.terms.role,
          address: shown.invited.terms.invite!.address,
          scope: shown.invited.terms.invite!.scope,
          coinKey: shown.coinPublicKey!
        })
      ).rejects.toThrow(/the approve-proposal act stopped at step 3: act\.approve-proposal\.why\.already-counted /u);
      expect(events.slice(before)).not.toContain('chain approve');
    });

    it("another seat's wallet approves the proposal as the page reads it from the proposal, and the chain holds the approval", async () => {
      const shown = addSignerByAddressIn(proposal, CO, KEY)!;
      /* RED WHEN: the proposal carries a coin key other than the one of the address typed, or rights other than the invitation's. */
      expect(shown.coinPublicKey).toBe(DEES_COIN_KEY);
      expect(shown.invited).toEqual(offer.invited);
      const before = events.length;
      const told = await run(ACTS.approve, bo, 'approve-proposal', {
        ...companyFields,
        proposal: proposal.id,
        kind: 'add-signer',
        personName: 'dee',
        role: shown.invited.terms.role,
        address: shown.invited.terms.invite!.address,
        scope: shown.invited.terms.invite!.scope,
        coinKey: shown.coinPublicKey!
      });
      expect(told.state).toBe('waiting-for-the-invitee');
      /* RED WHEN: the approving wallet says it approved and the chain holds no approval from it. */
      expect(events.slice(before)).toContain('chain approve');
    });

    it("the invitee's wallet takes the seat with its own proof at the proposal its invitation names, and asks to be admitted", async () => {
      await run(ACTS.seat, dee, 'seat-invited', { ...companyFields, token: TOKEN });
      leaf = deesSeat(0, APPROVER).leaf;
      /* RED WHEN: the proof is built for another proposal, salt, address or seat than the invitation and the raise name. */
      expect(seatsProved.at(-1)).toMatchObject({
        proposal: offer.invited.terms.proposal!.toLowerCase(),
        proposalSalt: offer.byAddress!.proposalSalt,
        invite: { addressSalt: offer.invited.terms.invite!.salt }
      });
      expect(storedSignerLeaf(seatsProved.at(-1)!.material, MidnightCommitments).toLowerCase()).toBe(leaf);
      /* RED WHEN: the seat is sent with an acceptance the link's token does not make. */
      expect(seatsSent.at(-1)).toEqual({ path: `/api/invites/${ID}/seat`, acceptance: acceptanceProofOf(TOKEN) });
      /* RED WHEN: the chain does not hold the seat at the leaf the wallet's own seat makes, under the proposal. */
      expect(await acmeReads.invitedSeats([offer.invited.terms.proposal!])).toEqual({
        [offer.invited.terms.proposal!.toLowerCase()]: leaf
      });
      const saved = dee.kept.accounts[CO]!;
      signerId = saved.signerId;
      /* RED WHEN: the wallet keeps the seat under an id the service did not give the request, or without the seat, invitation and inviter it joined by. */
      expect((await keptNow.at(CO).read((reads) => reads.getAccount()))!.pendingSigners.map((p) => p.id)).toContain(
        signerId
      );
      expect(saved).toMatchObject({
        seat: 0,
        invited: offer.invited,
        scope: APPROVER,
        rights: rightsOfRole('approver')
      });
      expect(bodyField(bodyField(saved.invitedBy, 'statement'), 'seat')).toBe(ADA.seat);
      /* RED WHEN: the wallet keeps an inviting entry other than the signed one the invitation's offer carried. */
      expect(saved.invitedBy).toEqual(inviter);
    });

    /* RED WHEN: an approval of a proposal the invitee's seat already carried out is refused as the wallet not approving, with no word that Finish adding is next. */
    it('an approval asked after the invitee took the seat is refused as carried out, and nothing is sent', async () => {
      const shown = addSignerByAddressIn(proposal, CO, KEY)!;
      const before = events.length;
      await expect(
        run(ACTS.approveByTheRaiser, ada, 'approve-proposal', {
          ...companyFields,
          proposal: proposal.id,
          kind: 'add-signer',
          personName: 'dee',
          role: shown.invited.terms.role,
          address: shown.invited.terms.invite!.address,
          scope: shown.invited.terms.invite!.scope,
          coinKey: shown.coinPublicKey!
        })
      ).rejects.toThrow(/the approve-proposal act stopped at step 3: act\.approve-proposal\.why\.carried-out /u);
      expect(events.length).toBe(before);
    });

    it("a seat's wallet finishes adding the signer at the seat the chain holds, with the role and coin key the proposal carries", async () => {
      const told = await run(ACTS.admit, bo, 'admit-signer', { ...companyFields, signer: signerId, personName: 'dee' });
      expect(told.state).toBe('admitted');
      /* RED WHEN: the roster admits the signer at another seat, id or coin key than the chain, the request and the proposal hold. */
      expect((await companyNow()).signers.find((x) => x.id === signerId)).toMatchObject({
        status: 'active',
        leafCommitment: leaf,
        coinPublicKey: DEES_COIN_KEY,
        name: 'dee'
      });
      /* RED WHEN: the company's key is wrapped for the new seat to a key its own saved wrapping secret does not open. */
      const wrapped = (await keptNow.at(CO).read((reads) => reads.getAccount()))!.wrappedKeys.find(
        (w) => w.signerId === signerId
      );
      expect(wrapped).toBeDefined();
      expect(unwrapKey(wrapped!, dee.kept.accounts[CO]!.wrappingSecret)).toBe(KEY);
    });

    it("the new signer's first records-key ask carries the inviting seat's entry, and their own entry and records key reach the company", async () => {
      /* RED WHEN: the new signer's wallet asks for its records key without the inviting seat's signed entry, and so refuses. */
      await run(ACTS.give, dee, 'give-vault-keys', companyFields);
      /* RED WHEN: the wallet keeps the company as its account other than as the one it was invited to by a seat it checked. */
      expect(dee.kept.pins?.[LABEL]).toMatchObject({ account: ADDRESS, from: 'invited' });
      expect(dee.kept.directoryEntriesOwed?.[CO]).toBeUndefined();
      const signing = signingPublicKeyOf(dee.kept.accounts[CO]!.signingSecret).toLowerCase();
      /* RED WHEN: the entry filed for the new seat names another seat, filing key or records key than the wallet's own. */
      const claim = (await keptNow.at(CO).read((reads) => reads.directoryFilingsOf()))
        .map((f) => f.change)
        .find((c) => c.kind === 'claim' && c.entry.statement.seat.toLowerCase() === leaf);
      expect(claim).toMatchObject({
        entry: { person: 'dee', statement: { signingKey: signing, wrappingKey: recordsKeyOf(dee) } }
      });
      /* RED WHEN: the new seat, an approver, whose role files no roster, folds its own offer into a version every device would refuse. */
      expect((await companyNow()).signers.find((x) => x.id === signerId)?.vaultKeys ?? null).toBeNull();
    });

    it("the upkeep of the inviting seat's next act gives the new seat each vault's secret, which the new signer opens with their own seat's key", async () => {
      const intent: ActIntent = { name: 'invite', fields: companyFields };
      const read = keptReach((c) => companyReachFor(c, chain, builderOf(ADA), why));
      const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
      const told: Record<string, string | number> = {};
      await upkeep.first.run(ctxOf(ada, intent, 1, 2, told));
      await upkeep.last.run(ctxOf(ada, intent, 2, 2, told));
      const signing = signingPublicKeyOf(dee.kept.accounts[CO]!.signingSecret).toLowerCase();
      /* RED WHEN: the offer of a seat that may not file the roster is not folded by the next seat that may, or carries vault keys at another seat or records key. */
      expect((await companyNow()).signers.find((x) => x.id === signerId)).toMatchObject({
        vaultKeys: { recordsKey: recordsKeyOf(dee), recordsKeySeat: leaf },
        directoryEntry: { statement: { seat: leaf, signingKey: signing } }
      });
      /* RED WHEN: the inviting seat's device does not believe the new seat's entry, with the role the invitation gave it and the records key it attested. */
      const seen = (await directoryOf(ADA)()).dir.seats.find((d) => d.seat.toLowerCase() === leaf);
      expect(seen).toMatchObject({ person: 'dee', role: 'approver', wrappingKey: recordsKeyOf(dee) });
      for (const v of VAULTS) {
        const filed = (await vaultStoreOf('nonce-secret').get(v))!;
        const adas = openNonceSecrets(filed, v, openerOf(ada, ADA.seat)).secrets;
        /* RED WHEN: a vault's secret is not given to the new seat, or the secret the new signer opens with their own seat's key is not that vault's. */
        expect(openNonceSecrets(filed, v, openerOf(dee, leaf)).secrets, v).toEqual(adas);
      }
    });

    it("every wallet's device, the new signer's own among them, believes the roster with the new signer seated at the role and rights agreed", async () => {
      const intent: ActIntent = { name: 'give-vault-keys', fields: companyFields };
      for (const [w, s] of [
        [ada, ADA],
        [bo, BO],
        [dee, null]
      ] as const) {
        const r = await keptReach((c) => companyReachFor(c, chain, builderOf(s), why)).at(ctxOf(w, intent, 1, 1, {}));
        const roster = await r.roster();
        /* RED WHEN: a device does not believe the new signer active at the seat the chain holds, with the coin key of the address invited. */
        expect(
          roster.signers.find((x) => x.id === signerId),
          w.person
        ).toMatchObject({
          status: 'active',
          leafCommitment: leaf,
          coinPublicKey: DEES_COIN_KEY
        });
        const here = await r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)();
        /* RED WHEN: a device does not believe the new seat's entry, with the role agreed and the records key the new signer attested. */
        expect(
          here.dir.seats.find((d) => d.seat.toLowerCase() === leaf),
          w.person
        ).toMatchObject({ person: 'dee', role: 'approver', wrappingKey: recordsKeyOf(dee) });
      }
      /* RED WHEN: the new signer's seat is not the one their own wallet makes at the rights the invitation gave. */
      expect(dee.kept.accounts[CO]).toMatchObject({
        scope: APPROVER,
        rights: rightsOfRole('approver'),
        invited: { terms: { role: 'approver', invite: { scope: APPROVER } } }
      });
      const deesScope = dee.kept.accounts[CO]!.scope;
      if (typeof deesScope !== 'string') throw new Error('the new signer kept no seat scope');
      expect(deesSeat(0, deesScope).leaf).toBe(leaf);
    });
  }
);

describe('AT ONE APPROVAL TO ADD A SIGNER, THE RAISING SEAT FINISHES ADDING THE PERSON IT INVITED', PROVES, () => {
  let TOKEN = '';
  let proposal: SealedProposal;
  let shown: NonNullable<ReturnType<typeof addSignerByAddressIn>>;

  it('the raising seat invites a second person by address once the company asks one approval, and its raise is the approval', async () => {
    const h = chains.get(CO)!;
    chains.set(CO, { ...h, approvals: 1, seatBar: 1 });
    await run(ACTS.invite, ada, 'invite', {
      ...companyFields,
      kind: 'signer',
      personName: 'eve',
      role: 'approver',
      address: EVES_ADDRESS
    });
    TOKEN = tokenShown();
    const offer = signerOfferKept(invitationIdOf(TOKEN));
    proposal = (await keptNow.at(CO).read((reads) => reads.listProposals())).find(
      (p) => String(p.chainId).toLowerCase() === offer.invited.terms.proposal!.toLowerCase()
    )!;
    shown = addSignerByAddressIn(proposal, CO, KEY)!;
    expect(shown.coinPublicKey).toBe(coinKeyOf(eve));
  });

  /* RED WHEN: after the invitee's own wallet took the seat at one approval, the raising seat is told to approve again, or cannot finish adding them. */
  it("the invitee takes the seat; the raiser's approval is refused as carried out, and the raiser finishes adding them", async () => {
    await run(ACTS.seat, eve, 'seat-invited', { ...companyFields, token: TOKEN });
    const signer = eve.kept.accounts[CO]!.signerId;
    expect((await keptNow.at(CO).read((reads) => reads.getAccount()))!.pendingSigners.map((p) => p.id)).toContain(
      signer
    );
    await expect(
      run(ACTS.approveByTheRaiser, ada, 'approve-proposal', {
        ...companyFields,
        proposal: proposal.id,
        kind: 'add-signer',
        personName: 'eve',
        role: shown.invited.terms.role,
        address: shown.invited.terms.invite!.address,
        scope: shown.invited.terms.invite!.scope,
        coinKey: shown.coinPublicKey!
      })
    ).rejects.toThrow(/act\.approve-proposal\.why\.carried-out/u);
    const told = await run(ACTS.admitByTheRaiser, ada, 'admit-signer', { ...companyFields, signer, personName: 'eve' });
    expect(told.state).toBe('admitted');
    expect((await companyNow()).signers.find((x) => x.id === signer)).toMatchObject({
      status: 'active',
      coinPublicKey: coinKeyOf(eve),
      name: 'eve'
    });
  });

  it("the admitted signer holds each vault's secret by the sealing key their seat published, and keeps it after the raising seat's next act", async () => {
    await run(ACTS.give, eve, 'give-vault-keys', companyFields);
    const leaf = String(
      (await companyNow()).signers.find((x) => x.id === eve.kept.accounts[CO]!.signerId)!.leafCommitment
    ).toLowerCase();
    /* RED WHEN: the admitted signer's give-vault-keys files no directory entry for their own seat. */
    const claims = async () =>
      (await keptNow.at(CO).read((reads) => reads.directoryFilingsOf()))
        .map((f) => f.change)
        .filter((c) => c.kind === 'claim');
    expect((await claims()).filter((c) => c.entry.statement.seat.toLowerCase() === leaf)).toHaveLength(1);
    const vaultRecordsSeen = new Map<string, SealedPool | null>();
    for (const v of VAULTS) vaultRecordsSeen.set(v, await vaultStoreOf('nonce-secret').get(v));
    const opens = (w: Wallet, at: string, v: string): unknown => {
      const seen = vaultRecordsSeen.get(v);
      if (seen === undefined || seen === null) return null;
      try {
        return openNonceSecrets(seen, v, openerOf(w, at)).secrets;
      } catch {
        return null;
      }
    };
    for (const v of VAULTS) {
      expect(opens(ada, ADA.seat, v), v).not.toBeNull();
      /* RED WHEN: a seat that published its sealing key when seated waits on its directory entry for each vault's secret. */
      expect(opens(eve, leaf, v), v).toEqual(opens(ada, ADA.seat, v));
    }
    const intent: ActIntent = { name: 'invite', fields: companyFields };
    const read = keptReach((c) => companyReachFor(c, chain, builderOf(ADA), why));
    const upkeep = upkeepSteps({ reach: read.at, renew: read.renew }, {});
    const told: Record<string, string | number> = {};
    await upkeep.first.run(ctxOf(ada, intent, 1, 2, told));
    await upkeep.last.run(ctxOf(ada, intent, 2, 2, told));
    for (const v of VAULTS) vaultRecordsSeen.set(v, await vaultStoreOf('nonce-secret').get(v));
    for (const v of VAULTS) {
      /* RED WHEN: the upkeep of the raising seat's next act, after the new signer gave their keys, takes each vault's secret from them. */
      expect(opens(eve, leaf, v), v).toEqual(opens(ada, ADA.seat, v));
    }
  });
});

describe(
  'A SIGNER INVITED WITH A NEW THRESHOLD IS SEATED WITH IT, AND ONE NO SEATS COULD MEET IS REFUSED BEFORE ANY WINDOW SENDS',
  PROVES,
  () => {
    let TOKEN = '';
    let proposal: SealedProposal;
    let shown: NonNullable<ReturnType<typeof addSignerByAddressIn>>;
    const approveAs = (threshold?: string) => ({
      ...companyFields,
      proposal: proposal.id,
      kind: 'add-signer',
      personName: 'fay',
      role: shown.invited.terms.role,
      address: shown.invited.terms.invite!.address,
      scope: shown.invited.terms.invite!.scope,
      coinKey: shown.coinPublicKey!,
      ...(threshold === undefined ? {} : { threshold })
    });

    it('RED WHEN: a threshold above the seats held once the seat is taken is kept, signed or raised', async () => {
      const h = chains.get(CO)!;
      chains.set(CO, { ...h, approvals: 1, seatBar: 2 });
      const seats = h.seats.seats.length;
      const keptBefore = Object.keys(ada.kept.seatInvitationsKept ?? {});
      const before = events.length;
      await expect(
        run(ACTS.invite, ada, 'invite', {
          ...companyFields,
          kind: 'signer',
          personName: 'gil',
          role: 'approver',
          address: GILS_ADDRESS,
          threshold: String(seats + 2)
        })
      ).rejects.toThrow(
        new RegExp(
          `act\\.invite\\.why\\.threshold-refused .*Once this seat is taken the company has ${seats + 1} signers, so it cannot need ${seats + 2} approvals`,
          'u'
        )
      );
      expect(Object.keys(ada.kept.seatInvitationsKept ?? {})).toEqual(keptBefore);
      expect(events.slice(before)).not.toContain('chain propose');
    });

    it('the inviting seat raises the seat with its new threshold bound in the signed invitation, and tells the page the approvals it holds and needs', async () => {
      const told = await run(ACTS.invite, ada, 'invite', {
        ...companyFields,
        kind: 'signer',
        personName: 'fay',
        role: 'approver',
        address: FAYS_ADDRESS,
        threshold: '3'
      });
      TOKEN = tokenShown();
      const offer = signerOfferKept(invitationIdOf(TOKEN));
      /* RED WHEN: the threshold asked is not in the invitation the signers approve. */
      expect(offer.invited.terms.invite!.threshold).toBe('3');
      proposal = (await keptNow.at(CO).read((reads) => reads.listProposals())).find(
        (p) => String(p.chainId).toLowerCase() === offer.invited.terms.proposal!.toLowerCase()
      )!;
      shown = addSignerByAddressIn(proposal, CO, KEY)!;
      /* RED WHEN: the invite tells the page no bar, or one nothing read from the chain: the raise is one approval, and the seat bar is two. */
      expect(told).toMatchObject({ state: 'filed', approvals: 1, needed: 2 });
    });

    it('another seat approves it only at the threshold its window showed', async () => {
      expect(proposal, 'the raise before this one did not finish, so there is no proposal to approve').toBeDefined();
      const before = events.length;
      /* RED WHEN: a seat is approved whose proposal sets another threshold than the window showed, or one where the window showed none. */
      await expect(run(ACTS.approve, bo, 'approve-proposal', approveAs('4'))).rejects.toThrow(
        /act\.approve-proposal\.why\.not-approved .*sets the approvals needed to 3/u
      );
      await expect(run(ACTS.approve, bo, 'approve-proposal', approveAs())).rejects.toThrow(
        /act\.approve-proposal\.why\.not-approved .*sets the approvals needed to 3/u
      );
      expect(events.slice(before)).not.toContain('chain approve');
      const told = await run(ACTS.approve, bo, 'approve-proposal', approveAs('3'));
      expect(told.state).toBe('waiting-for-the-invitee');
      expect(events.slice(before)).toContain('chain approve');
    });

    it("the invitee's wallet takes the seat with the threshold the signers approved, and the account needs that many approvals from then on", async () => {
      expect(TOKEN, 'the raise before this one did not finish, so there is no invitation to take the seat by').not.toBe(
        ''
      );
      await run(ACTS.seat, fay, 'seat-invited', { ...companyFields, token: TOKEN });
      /* RED WHEN: the seat is proved with another threshold than the signed invitation's, which the chain refuses. */
      expect(seatsProved.at(-1)!.newThreshold).toBe('3');
      /* RED WHEN: the account does not need the new threshold once the seat is taken. */
      expect((await acmeReads.holders()).approvals).toBe(3);
    });
  }
);
