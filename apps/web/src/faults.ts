/* A mistake in this application's own code, never the person's: each carries a code to read out from the console, naming the place. */
export const FAULT = {
  noSession: 'web-1-no-session',
  noVisitor: 'web-2-no-visitor',
  noCurrentPage: 'web-3-no-current-page',
  noRightPanel: 'web-4-no-right-panel',
  noValueForAddress: 'web-6-no-value-for-address',
  noScreenInModule: 'web-7-no-screen-in-module',
  noCompanyRecords: 'web-8-no-company-records',
  vaultCompanyDidNotOpen: 'web-9-vault-company-did-not-open',
  vaultPaymentsNotAsked: 'web-10-vault-payments-not-asked',
  companyKeysWithNoAccount: 'web-11-company-keys-with-no-account',
  noClaimCheckInTheBuilder: 'web-14-no-claim-check-in-the-builder',
  noAccountToReadProposalsFrom: 'web-15-no-account-to-read-proposals-from',
  noIndexerToReadProposalsAt: 'web-16-no-indexer-to-read-proposals-at',
  policyReadReadsNothingElse: 'web-17-policy-read-reads-nothing-else',
  directoryWithNoKeysHere: 'web-19-directory-with-no-keys-here',
  readerHoldsNoSeat: 'web-20-reader-holds-no-seat',
  judgeAskedAnotherCompany: 'web-21-judge-asked-another-company',
  pageListNotSelfNamed: 'web-22-page-list-not-self-named',
  serviceAnsweredNoAccount: 'web-23-service-answered-no-account',
  serviceAnsweredNoList: 'web-24-service-answered-no-list',
  noAccountToReadRunsFrom: 'web-25-no-account-to-read-runs-from'
} as const;

export type FaultCode = (typeof FAULT)[keyof typeof FAULT];

/** Thrown for a mistake in the code. Its message is its code. */
export class Fault extends Error {
  readonly code: FaultCode;
  constructor(code: FaultCode) {
    super(code);
    this.code = code;
  }
}
