/** The super admins' contracts on a chain stood in here, each person's own wallet over them, and a wallet that sends a change. */
import * as L from '@midnightntwrk/ledger-v9';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type ChainRead,
  committeeJoinFor,
  committeeSignaturesFor,
  committeeUpdateOf
} from 'midnight-identity/profile/committee-sign';
import { companyLabelOf, readAccountAddress } from 'midnight-identity/profile/company-label';
import {
  type CommitteeRequest,
  parseAsk,
  REQUEST_SCHEMA,
  type SuperAdminChangeOnTheWire
} from 'midnight-identity/profile/request';
import { z } from 'zod';

import { type AccountVaultsView, committeeReadsOf } from './committee-reads.js';
import {
  approveFromAFile,
  joinFromAFile,
  type ProposalFile,
  raiseFromTheChain,
  type SuperAdminChangeProgress,
  type SuperAdminChangeRaised,
  type SuperAdminContractStanding,
  type SuperAdminDoors,
  type SuperAdminsAskedFor
} from './governance-from-the-chain.js';
import { MayStillLand, NotHandedOver } from './hand-over.js';
import {
  superAdminChangeSent,
  type SuperAdminChangeShown,
  type SuperAdminSendDoors
} from './super-admin-change-sent.js';
import { superAdminLedgerOf } from './super-admin-ledger.js';

export const LABEL = companyLabelOf(new Uint8Array(32).fill(0xc1));
export const ACCOUNT = 'a0'.repeat(32);
export const ADOPTED = 'b1'.repeat(32);
export const RETIRED = 'b2'.repeat(32);
export const CREATED = 'b3'.repeat(32);
export const failed = (why: string): never => {
  throw new Error(why);
};
export const ACCOUNT_ADDRESS = readAccountAddress(ACCOUNT) ?? failed('the account address is not one');
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const bytes = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));

type Key = { tag: string; value: string };
/** A key or a signature as the ledger takes it. */
export const ledgerKey = (k: Key): L.SignatureVerifyingKey =>
  k.tag === 'schnorr' || k.tag === 'ecdsa' ? { tag: k.tag, value: k.value } : failed('not a ledger key');
export const person = () => identityFromWords(newWords().join(' '));
export const alice = person();
export const bob = person();
export const carol = person();
export const olga = person();
export const stranger = person();
export const keyOf = (who: ReturnType<typeof person>): Key => {
  const k = committeeKeyFor(who, LABEL);
  return { tag: k.tag, value: k.value.toLowerCase() };
};
export const [A, B, C, O, S] = [keyOf(alice), keyOf(bob), keyOf(carol), keyOf(olga), keyOf(stranger)];

interface Contract {
  committee: Key[];
  threshold: number;
  counter: bigint;
  view?: AccountVaultsView & Record<string, unknown>;
  /** The account a vault is pinned to, where it is not this company's. */
  pinnedTo?: string;
}

/** The company on the chain: Alice and Bob hold the account and two vaults at two; a vault it created is still held by Olga alone. */
export const companyOnChain = (): Record<string, Contract> => ({
  [ACCOUNT]: {
    committee: [A, B],
    threshold: 2,
    counter: 3n,
    view: { retiredAt: [[bytes(RETIRED), 1n]], vaults: [bytes(ADOPTED)] }
  },
  [ADOPTED]: { committee: [A, B], threshold: 2, counter: 1n },
  [RETIRED]: { committee: [A, B], threshold: 2, counter: 5n },
  [CREATED]: { committee: [O], threshold: 1, counter: 0n }
});

/** The bytes the chain checks a signature against, for the counter and committee the test's chain holds. */
export const updateData = (address: string, to: { committee: readonly Key[]; threshold: number }, counter: bigint) =>
  committeeUpdateOf(L, { address, counter, to: { committee: to.committee.map(ledgerKey), threshold: to.threshold } })
    .dataToSign;

/** The chain as a person's own wallet reads it at its indexer: every vault here is pinned to the company's account. */
let seenByTheWallets: () => ChainRead = () => new Map();

/** One contract's update as the stand-in for a proved transaction carries it. */
interface Update {
  readonly address: string;
  readonly counter: string;
  readonly to: { readonly committee: readonly Key[]; readonly threshold: number };
  readonly signatures: readonly { readonly index: number; readonly signature: Key }[];
}
const keyShape = z.object({ tag: z.string(), value: z.string() });
const updateShape = z.object({
  address: z.string(),
  counter: z.string(),
  to: z.object({ committee: z.array(keyShape), threshold: z.number() }),
  signatures: z.array(z.object({ index: z.number(), signature: keyShape }))
});
const updateRead = (tx: string): Update => updateShape.parse(JSON.parse(tx));

/** How the network takes an update sent: lands and shows, lands with the answer lost, is taken and never lands, or is refused before it goes. */
type Taken = 'lands' | 'lost' | 'never-lands' | 'refused';

/** The company on a chain that applies an update only when its signatures verify as the ledger checks them. */
export function world(contracts = companyOnChain()) {
  const sends: { address: string; indexes: number[] }[] = [];
  const takes = new Map<string, Taken>();
  const unread = new Set<string>();
  const shown: SuperAdminChangeShown[] = [];
  seenByTheWallets = () =>
    new Map(
      Object.entries(contracts).map(([address, c]) => [
        address,
        {
          of: 'read' as const,
          committee: c.committee,
          threshold: c.threshold,
          counter: c.counter,
          pinnedTo: address === ACCOUNT ? null : (c.pinnedTo ?? ACCOUNT)
        }
      ])
    );
  const stateOf = (address: string) => {
    const c = contracts[address]!;
    return {
      maintenanceAuthority: {
        committee: c.committee.map((k) => ({ ...k })),
        threshold: c.threshold,
        counter: c.counter
      },
      data: c.view ?? {}
    };
  };
  const readers = {
    runtimeState: { deserialize: (b: Uint8Array) => stateOf(hex(b)) },
    accountLedger: (data: AccountVaultsView) => data
  };
  const chain = {
    contractState: async (address: string) =>
      contracts[address] === undefined || unread.has(address) ? null : { serialize: () => bytes(address) }
  };
  const lands = (update: Update): void => {
    const c = contracts[update.address]!;
    if (update.counter !== c.counter.toString()) throw new Error('the counter moved');
    const data = updateData(update.address, update.to, c.counter);
    const good = update.signatures.filter(
      (s, i, all) =>
        (i === 0 || s.index > all[i - 1]!.index) &&
        L.verifySignature(ledgerKey(c.committee[s.index]!), data, ledgerKey(s.signature))
    );
    if (good.length !== update.signatures.length || good.length < c.threshold) throw new Error('the chain refused it');
    contracts[update.address] = {
      ...c,
      committee: update.to.committee.map((k) => ({ ...k })),
      threshold: update.to.threshold,
      counter: c.counter + 1n
    };
  };
  /** The network as a wallet's hand-over reaches it. */
  const take = async (tx: string): Promise<void> => {
    const update = updateRead(tx);
    const how = takes.get(update.address) ?? 'lands';
    if (how === 'refused')
      throw new NotHandedOver('neither our service nor this wallet paid the fee. Nothing was sent.');
    sends.push({ address: update.address, indexes: update.signatures.map((s) => s.index) });
    if (how === 'never-lands') throw new MayStillLand('the network did not answer');
    lands(update);
    if (how === 'lost') throw new MayStillLand('the network did not answer');
  };
  return { contracts, sends, takes, unread, shown, readers, chain, take, lands };
}

/** What a super admin's wallet sends a change with: its own reads of the chain, and the network. */
export const sendDoorsOf = (w: World, over: Partial<SuperAdminSendDoors> = {}): SuperAdminSendDoors => ({
  chain: committeeReadsOf(w.readers, w.chain),
  ledger: superAdminLedgerOf(L),
  watch: { everyMs: 1, withinMs: 2, sleep: async () => undefined },
  handOver: { path: 'chain', toChain: async (tx) => w.take(tx) },
  build: async ({ authority, address, to, signatures }) =>
    signatures.length < authority.threshold
      ? null
      : JSON.stringify({ address, counter: authority.counter.toString(), to, signatures }),
  shown: async (change) => {
    w.shown.push(change);
  },
  ...over
});

/** The change `file` sent by a wallet, with every signature the file carries. */
export const sentBy = (w: World, file: ProposalFile, over: Partial<SuperAdminSendDoors> = {}) =>
  superAdminChangeSent(sendDoorsOf(w, over), {
    company: LABEL,
    account: ACCOUNT_ADDRESS,
    change: file,
    signatures: file.signatures ?? []
  });

const askOf = (fields: Record<string, unknown>): CommitteeRequest => {
  const ask = parseAsk(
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
  if (ask.kind !== 'committee' || ask.press === 'request') return failed('the ask is not a committee request');
  return ask;
};

export const walletOf = (
  who: ReturnType<typeof person>,
  over: Partial<SuperAdminDoors['wallet']> = {}
): SuperAdminDoors['wallet'] => ({
  key: async () => keyOf(who),
  signUpdates: async (ask) => {
    const request = askOf({
      company: ask.company,
      account: ask.account,
      change: ask.change,
      salt: ask.salt,
      changeBytes: hex(ask.bytes),
      joined: ask.joined,
      contracts: ask.contracts
    });
    const signed = committeeSignaturesFor(L, who, request, seenByTheWallets(), Date.now());
    return { signer: signed.signer, signatures: signed.signatures };
  },
  signJoin: async (ask) => {
    const request = askOf({
      company: ask.company,
      account: ask.account,
      change: ask.change,
      salt: ask.salt,
      changeBytes: hex(ask.bytes),
      joining: true
    });
    const signed = committeeJoinFor(L, who, request, seenByTheWallets(), Date.now());
    return { signer: signed.signer, signature: signed.signature };
  },
  ...over
});

export const joinSignatureOf = (who: ReturnType<typeof person>, b: Uint8Array): string =>
  L.signData(committeeSigningKeyFor(who, LABEL), b).value;

export type World = ReturnType<typeof world>;
export const doorsOf = (
  w: World,
  who: ReturnType<typeof person>,
  over: Partial<SuperAdminDoors> = {}
): SuperAdminDoors => ({
  chain: committeeReadsOf(w.readers, w.chain),
  ledger: superAdminLedgerOf(L),
  createdByTheCompany: [CREATED],
  seats: [{ seat: 's'.repeat(64), person: 'alice', committeeKey: A }],
  wallet: walletOf(who),
  random: (n) => new Uint8Array(n).fill(7),
  ...over
});
/* Bob holds no seat, no records and no session with the service: only his wallet and its indexer. */
export const noSeat = (w: World, over: Partial<SuperAdminDoors> = {}) =>
  doorsOf(w, bob, { seats: [], createdByTheCompany: [], ...over });

export const ADD_CAROL: SuperAdminsAskedFor['change'] = { kind: 'super-admins', committee: [A, B, C], threshold: 2 };
export const raise = (w: World, change: SuperAdminsAskedFor['change'] = ADD_CAROL): Promise<SuperAdminChangeRaised> =>
  raiseFromTheChain(doorsOf(w, alice), {
    change,
    company: LABEL,
    account: ACCOUNT,
    summary: 'Carol joins the super admins'
  });
export const PEOPLE = [alice, bob, carol, olga, stranger];
export async function joinedByAll(w: World, file: ProposalFile, joining: readonly Key[]): Promise<ProposalFile> {
  let f = file;
  for (const k of joining)
    f = await joinFromAFile(
      doorsOf(
        w,
        PEOPLE.find((p) => keyOf(p).value === k.value)!
      ),
      f
    );
  return f;
}
export const REMOVE_CAROL: SuperAdminsAskedFor['change'] = { kind: 'super-admins', committee: [A, B], threshold: 2 };
export const changeOf = (file: ProposalFile): SuperAdminChangeOnTheWire =>
  file.change.kind === 'super-admins' ? file.change : failed('the file carries no change of the super admins');
export const statesOf = (p: SuperAdminChangeProgress): SuperAdminContractStanding['state'][] =>
  p.contracts.map((c) => c.state);

/** The change `change` raised, joined by every key it adds and approved by `approvers`, as the file each of them hands on. */
export async function approvedBy(
  w: World,
  change: SuperAdminsAskedFor['change'],
  approvers: readonly ReturnType<typeof person>[]
): Promise<ProposalFile> {
  const { file, joining } = await raise(w, change);
  let f = await joinedByAll(w, file, joining);
  for (const who of approvers) f = (await approveFromAFile(doorsOf(w, who), f)).file;
  return f;
}
