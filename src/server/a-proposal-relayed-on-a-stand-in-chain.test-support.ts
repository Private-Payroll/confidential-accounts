/**
 * The proposal relay routes over a stand-in chain, for the tests that write through them; importing this mounts them for the importing test file.
 * `chain` is what the stand-in answers, reset with one open proposal `P` before each test.
 */
import { pureCircuits } from 'vaults-contracts/account';
import { pureCircuits as vaultPure } from 'vaults-contracts/vault';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { adoptionRoundOf, firstSecretRunCarriedOf } from 'vaults-core/midnight/vault-start.js';
import { beforeAll, beforeEach } from 'vitest';

import { aCompanyOfTwoSeats, ADA, BO, CO, EVE, keptNow, sendAs, store } from './a-company-of-two-seats.test-support.js';
import type { ClosedOnChain } from './proposal-closed-on-chain.js';
import { proposalRelayRoutes } from './proposal-relays.js';

/* ── the chain, stood in ─────────────────────────────────────────────────── */

export const open = new Map<string, number>();
/* The vaults the company's account lists on the stand-in chain: those it adopted. */
export const adopted = new Set<string>();
/* The commitment of the secret each vault holds on the stand-in chain; a vault not named holds none. */
export const secrets = new Map<string, string>();
/* The vaults whose every sealed copy is written on the stand-in chain; the others are not started. */
export const started = new Set<string>();
/** What the stand-in chain answers, set by each test and reset before it. */
export const chain = {
  unreadable: false,
  /** The time of the newest block the stand-in indexer names, in milliseconds; null when it does not answer. */
  chainTime: null as number | null,
  /** How the stand-in account's history shows a proposal closed, or that it never held it. */
  history: 'never' as ClosedOnChain,
  /** The stand-in history behind the chain's own read: it has not yet seen the raise that read holds open. */
  historyBehind: false,
  /** Run once while the route reads which vaults are adopted, so a test can write while the chain is read. */
  whileRead: null as (() => Promise<void>) | null
};
export const ledger = {
  wiring: 'simulated' as const,
  status: async (): Promise<LedgerStatus | null> =>
    chain.unreadable
      ? null
      : {
          assets: [],
          openProposals: [...open].map(([id, approvals]) => ({
            id: id as Hex,
            change: '00'.repeat(32) as Hex,
            approvals
          })),
          threshold: 2,
          vaultThresholds: [],
          signerCount: 2,
          movementCount: 0,
          retiredVaults: []
        }
};

aCompanyOfTwoSeats((app, deps) => {
  app.use(
    proposalRelayRoutes({
      signedIn: deps.signedIn,
      member: deps.member,
      store: store(),
      ledger,
      wiring: () => ledger.wiring,
      directoryOf: deps.directoryOf,
      recordRefusal: () => undefined,
      proposalIdOf: (h, salt, vault) => MidnightCommitments.proposalId(h as Hex, salt as Hex, vault as Hex | undefined),
      adoptionOf: (vault, again) => adoptionRoundOf(pureCircuits, vault, again),
      vaultsAdopted: async () => {
        const meanwhile = chain.whileRead;
        chain.whileRead = null;
        await meanwhile?.();
        return chain.unreadable ? null : [...adopted];
      },
      firstSecretRunOf: (vault, parts) =>
        firstSecretRunCarriedOf({ vault: vaultPure, account: pureCircuits }, vault, parts),
      vaultSecretOf: async (vault) =>
        chain.unreadable ? null : { commitment: secrets.get(vault) ?? '00'.repeat(32), started: started.has(vault) },
      closedOnChain: async (_accountId, chainId) =>
        open.has(chainId) && !chain.historyBehind ? 'open' : chain.history,
      chainTimeOf: async () => {
        if (chain.chainTime === null) throw new Error('the indexer did not answer');
        return chain.chainTime;
      }
    })
  );
});

beforeAll(async () => {
  /* Cy is a member of Ada's company and holds no seat on it. */
  const acme = (await keptNow.at(CO).read((r) => r.getAccount()))!;
  await keptNow.account({ ...acme, memberUserIds: [...acme.memberUserIds, 'cy'] });
});

export const P = 'prp_relayedAAAAA';
export const CHAIN = '22'.repeat(32);
export const proposal = (over: Partial<SealedProposal> = {}): SealedProposal => ({
  id: P,
  accountId: CO,
  status: 'open',
  createdAt: '2026-10-07T00:00:00.000Z',
  digest: '11'.repeat(32) as Hex,
  chainId: CHAIN as Hex,
  approvalCount: 0,
  keyEpoch: 0,
  sealed: { iv: '', tag: '', body: '' },
  ...over
});

beforeEach(async () => {
  open.clear();
  adopted.clear();
  secrets.clear();
  started.clear();
  chain.unreadable = false;
  chain.whileRead = null;
  chain.chainTime = Date.parse(proposal().createdAt);
  chain.history = 'never';
  chain.historyBehind = false;
  await keptNow.proposal(proposal());
});

/** The filing key each person's device sends with a relay: its own seat's, or, for one with no seat here, a key no entry names. */
export const FILER: Readonly<Record<string, string>> = {
  ada: ADA.statement.signingKey,
  bo: BO.statement.signingKey,
  eve: EVE.statement.signingKey
};
const RELAYS = /\/(cancel|carried)$/u;
/** A request as the person's device sends it: a relay carries the device's filing key unless the body names its own. */
export const post = (who: string | null, path: string, body: unknown) => {
  const carried =
    RELAYS.test(path) && typeof body === 'object' && body !== null && !('filer' in body)
      ? { filer: FILER[who ?? ''] ?? 'cc'.repeat(32), ...body }
      : body;
  return sendAs(who)(path, { method: 'POST', body: JSON.stringify(carried) });
};
