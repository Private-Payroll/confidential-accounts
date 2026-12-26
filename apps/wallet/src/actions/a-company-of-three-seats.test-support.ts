/** A company of three seats whose first seat is this wallet's, as the wallet's policy and retire tests read it. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';
import { EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import type { HandOver } from 'vaults-web-shared/hand-over.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';

import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectorySeat,
  aDirectoryWith,
  aSignerAt,
  judgesServing,
  rosterReadsServing
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { viewOverItsApi } from './step-views.test-support.js';

/** The three seats the chain holds, this wallet's first; a test takes one off and puts it back. */
export const THREE_SEATS = ['a1', 'a2', 'a3'].map((x) => x.repeat(32));

/** What a test says of the company as it stands now, each read when the wallet asks. */
export interface ThreeSeatsNow {
  readonly label: CompanyLabel;
  readonly bars: () => Partial<Awaited<ReturnType<CompanyReach['holders']>>>;
  readonly rounds: () => Readonly<Record<string, RoundOnChain>>;
  readonly vault: string;
  readonly called: string[];
  readonly handOver: HandOver;
}

/** The wallet's reach of the company `now` describes, writing each read of the service into `now.called`. */
export const aCompanyOfThreeSeats = (now: ThreeSeatsNow) =>
  viewOverItsApi({
    ...aCompanyReachServing({
      accountId: 'acc_1',
      label: now.label,
      account: ACCOUNT,
      seat: {
        signerId: 's1',
        signingSecret: '01'.repeat(32),
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: 'cc'.repeat(32)
      },
      leaf: THREE_SEATS[0]!,
      companyKey: '11'.repeat(32),
      companyKeys: aCompanyKeyHere(),
      holders: async () => ({ ...holdersAdopting([now.vault]), seats: THREE_SEATS, account: ACCOUNT, ...now.bars() }),
      judges: judgesServing({
        directoryHereFor: () => async () =>
          aDirectoryWith(
            'acc_1',
            THREE_SEATS.map((seat) => aDirectorySeat(seat, { rights: EVERY_RIGHT }))
          ),
        filingJudgeFor: () => async () => () => null,
        leavesFor: () => async () => [],
        rosterReadsFor: () => rosterReadsServing({})
      }),
      roster: async () => ({
        ...acmeAccountOf(
          'acc_1',
          THREE_SEATS.map((leaf, i) => aSignerAt(`s${i + 1}`, leaf)),
          ACCOUNT,
          now.label
        ),
        notBelieved: [],
        refused: []
      }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) =>
          Object.fromEntries(chainIds.map((id) => [id, now.rounds()[id] ?? { held: 'never', approvals: 0 }])),
        companyWide: async () => 'cc'.repeat(32),
        runsOutrun: async () => ({})
      }),
      chain: aChainServing({ callState: async () => null }),
      handOver: now.handOver
    }),
    api: async (path: string, init?: RequestInit) => {
      now.called.push(`${init?.method ?? 'GET'} ${path}`);
      return [];
    }
  });
