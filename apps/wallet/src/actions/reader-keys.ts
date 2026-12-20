import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import type { ReadKeysReleased } from 'midnight-identity/profile/read-keys-release';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';

import { companyJudges } from '../../../../packages/web-shared/src/company-judges.js';
import type { ViewHeld } from '../../../../packages/web-shared/src/company-view.js';
import { serviceNotReached } from '../../../../packages/web-shared/src/hand-over.js';
import {
  grantsReadWith,
  type PurposeWrapsHeld,
  type ReaderKeysFound,
  readerKeysHere
} from '../../../../packages/web-shared/src/purpose-wraps.js';
import {
  type ReaderDirectoryDoors,
  readerDirectoryFor
} from '../../../../packages/web-shared/src/reader-directory-here.js';
import { treeKeptInMemory } from '../../../../packages/web-shared/src/tree-kept-here.js';
import type { VaultBuilderClient } from '../../../../packages/web-shared/src/vault-worker-client.js';
import { messageOf } from '../../../../src/core/what-was-thrown.js';
import { payKeyCircuitsHere } from '../../../../src/midnight/pay-key-commitment.js';
import { companyAnchorsOnChain, ownChainReadsOf, rolesOn } from '../chain/view-doors.js';
import { readerKeypairOfThisWallet } from '../screens/join-code-reader-key.js';
import { type CompanyChain, RECORDS_UNREACHED } from './company-reach.js';
import { type ActionDefinition, type ShownLine, type StepContext, StepRefused, type Words } from './definition.js';
import { ActionStopped } from './run.js';

/**
 * Reads a company as one of its readers and hands the page only the keys its read grant in force wraps to this wallet,
 * believed as every device believes a grant; it signs and sends nothing and keeps no anchor checkpoint.
 */
export interface ReaderKeysReach {
  readonly chain: () => CompanyChain;
  readonly builder: () => VaultBuilderClient;
  /** What `chainReadsOf` reads off the network, read some other way than `chain` and `builder`; for a test. */
  readonly readsFor?: (company: ReadCompany) => ChainReads;
}

type ReadCompany = { readonly accountId: string; readonly label: CompanyLabel; readonly account: AccountAddress };
type ChainReads = Pick<
  ReaderDirectoryDoors,
  'leaves' | 'retiredOnChain' | 'anchored' | 'invitedSeats' | 'proposalIdentity'
> & {
  readonly holders: () => Promise<AccountHoldersRead>;
};

const why = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.reader-keys.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const refuse = (key: string, values?: Readonly<Record<string, string | number>>): never => {
  throw new StepRefused(why(key, values));
};

/** The company the page names, or why it names none this wallet can read. */
const companyOf = (fields: Readonly<Record<string, string>>): ReadCompany | Words => {
  const label = readCompanyLabel(fields['company']);
  const account = readAccountAddress(fields['account']);
  const accountId = fields['record'] ?? '';
  return label === null || account === null || accountId === '' ? why('not-a-company') : { accountId, label, account };
};

/** The keys `held` carries, in the one shape the page reads (`readReleasedReadKeys`). */
export const releasedOf = (held: PurposeWrapsHeld): ReadKeysReleased => ({
  accountId: held.accountId,
  byEpoch: Object.fromEntries([...held.byEpoch].map(([epoch, keys]) => [String(epoch), Object.fromEntries(keys)]))
});

/**
 * The reader's one view of the company and what the network says of it, read through this wallet's chain reads and
 * builder unless `readsFor` reads it.
 */
function readerViewOf(
  ctx: StepContext,
  reach: ReaderKeysReach,
  c: ReadCompany
): ChainReads & { readonly view: ViewHeld<AccountHoldersRead> } {
  const chain = (): CompanyChain => reach.chain();
  const builder = (): VaultBuilderClient => reach.builder();
  const given = reach.readsFor?.(c);
  const holders =
    given?.holders ??
    (async (): Promise<AccountHoldersRead> => {
      const read = await chain().holders(c.account, c.label);
      if ('key' in read) throw new StepRefused(read);
      return read;
    });
  /* The judges are made after the view they read through, and the view's anchor reads are the judges'. */
  let judges: ReturnType<typeof companyJudges> | null = null;
  const made = (): ReturnType<typeof companyJudges> =>
    judges ??
    (() => {
      throw new Error('the company was read before its judges were made.');
    })();
  const view = ctx.viewFor(
    c.accountId,
    {
      holders,
      onChain: async () => companyAnchorsOnChain(builder(), c.account, chain().indexer),
      builder: {
        anchorHeads: (ask) => builder().anchorHeads(ask),
        retiredSeatKeys: (seats) => builder().retiredSeatKeys(seats)
      },
      roles: (asked) => rolesOn(chain(), c.account, c.label)(asked),
      kept: () => treeKeptInMemory(),
      chain: ownChainReadsOf({ callState: (account) => chain().callState(account) }, c.account),
      directory: async () => {
        throw new Error('a reader holds no seat, so it believes no seat directory of its own.');
      }
    },
    (v, asked) => made().heldReaderFor(c.accountId, c.account)(v, asked)
  );
  /* A reader has no seat: no key of its own to judge with, no served key, no company key released. */
  judges = companyJudges({
    payKeyCircuits: payKeyCircuitsHere,
    indexer: async () => chain().indexer,
    builder: async () => builder(),
    view: (id) => {
      if (id !== c.accountId) throw new Error('that is not the company this action reads.');
      return view.current();
    },
    keysFor: () => null,
    servedKeyFor: () => {
      throw new Error('a reader is given no company key.');
    },
    released: () => null,
    askReleased: async () => null,
    treeKept: () => treeKeptInMemory(),
    openAccount: async () => null,
    seatsAdmittedFor: async () => new Set(),
    noAccount: () => refuse('not-on-chain')
  });
  return given !== undefined
    ? { ...given, view }
    : {
        view,
        holders,
        leaves: judges.leavesFor(c.account),
        retiredOnChain: (seats) => judges.retiredOnChainFor(c.accountId, c.label, c.account)(seats),
        anchored: judges.anchoredForAReader(c.accountId, c.label, c.account),
        invitedSeats: judges.invitedSeatsFor(c.label, c.account),
        proposalIdentity: judges.identityHere
      };
}

/** What the read grants in force give this wallet, read through the reader's view of the company and judged here. */
async function readKeysInForce(ctx: StepContext, reach: ReaderKeysReach, c: ReadCompany): Promise<ReaderKeysFound> {
  const { view, holders: _onTheChain, ...reads } = readerViewOf(ctx, reach, c);
  const pair = readerKeypairOfThisWallet(ctx.held.identity, c.label);
  return readerKeysHere({
    accountId: c.accountId,
    versions: grantsReadWith((asked) => view.current().records(asked), c.accountId),
    me: { recipient: pair.publicKey, wrappingSecret: pair.secret },
    directoryFor: readerDirectoryFor({ view: view.current(), label: c.label, account: c.account, ...reads })
  });
}

/** **THE WALLET ACT THAT HANDS A READER'S PAGE THE READ KEYS ITS GRANT IN FORCE NAMES, FOR ONE COMPANY.** */
export function readerKeysAction(reach: ReaderKeysReach): ActionDefinition {
  return Object.freeze({
    headline: 'act.reader-keys.headline',
    shown: async (intent): Promise<readonly ShownLine[]> => [
      { key: 'act.reader-keys.shown.company', values: { label: String(intent.fields['company'] ?? '') }, from: 'page' },
      { key: 'act.reader-keys.shown.keys', from: 'action' },
      { key: 'act.reader-keys.shown.nothing-else', from: 'action' }
    ],
    checks: [{ key: 'act.reader-keys.check.grant' }],
    check: async (intent) => {
      const c = companyOf(intent.fields);
      return 'key' in c ? c : null;
    },
    steps: () => [
      {
        title: { key: 'act.reader-keys.step.read' },
        run: async (ctx) => {
          const c = companyOf(ctx.intent.fields);
          if ('key' in c) throw new StepRefused(c);
          let found: ReaderKeysFound;
          try {
            found = await readKeysInForce(ctx, reach, c);
          } catch (e) {
            if (e instanceof ActionStopped || e instanceof StepRefused) throw e;
            if (serviceNotReached(e)) throw new StepRefused(RECORDS_UNREACHED);
            if (typeof e === 'object' && e !== null && 'status' in e && e.status === 404)
              return refuse('not-a-reader-here');
            return refuse('not-read', { says: messageOf(e) });
          }
          if (found.of === 'taken-away') return refuse('taken-away');
          if (found.of === 'none' || found.held.byEpoch.size === 0) return refuse('no-grant');
          ctx.releaseReadKeys(releasedOf(found.held));
        }
      }
    ]
  } satisfies ActionDefinition);
}
