/* The device's worker as a test stands it in: what the test hands it answers, and any other ask is refused by name. */
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';

const notAsked = (ask: string) => async (): Promise<never> => {
  throw new Error(`this test's worker is never asked for ${ask}`);
};

/** A worker that answers each ask `answers` holds, and refuses every other ask of the worker by name. */
export const aWorkerAnswering = (answers: Partial<VaultBuilderClient>): VaultBuilderClient => ({
  proofsInProgress: () => [],
  deploy: notAsked('deploy'),
  handover: notAsked('handover'),
  deposit: notAsked('deposit'),
  commitments: notAsked('commitments'),
  stepKept: notAsked('stepKept'),
  vaultOnChain: notAsked('vaultOnChain'),
  vaultsOnChain: notAsked('vaultsOnChain'),
  chainAtOneBlock: notAsked('chainAtOneBlock'),
  eventsOf: notAsked('eventsOf'),
  createdBy: notAsked('createdBy'),
  ownSeat: notAsked('ownSeat'),
  secretIsTheVaults: notAsked('secretIsTheVaults'),
  notesForPayment: notAsked('notesForPayment'),
  paymentsFit: notAsked('paymentsFit'),
  afterPayment: notAsked('afterPayment'),
  confirmPayment: notAsked('confirmPayment'),
  creatingTransaction: notAsked('creatingTransaction'),
  payout: notAsked('payout'),
  mergeNotes: notAsked('mergeNotes'),
  payoutPublicly: notAsked('payoutPublicly'),
  proposalIdentity: notAsked('proposalIdentity'),
  vouchedRunIdentity: notAsked('vouchedRunIdentity'),
  companyWide: notAsked('companyWide'),
  spendingPolicyKeys: notAsked('spendingPolicyKeys'),
  spendingPolicyKeysOfEach: notAsked('spendingPolicyKeysOfEach'),
  policyBarKey: notAsked('policyBarKey'),
  governedCall: notAsked('governedCall'),
  clearRun: notAsked('clearRun'),
  periodTotal: notAsked('periodTotal'),
  runCharged: notAsked('runCharged'),
  lastRecovery: notAsked('lastRecovery'),
  anchorHeads: notAsked('anchorHeads'),
  anchorTag: notAsked('anchorTag'),
  seatOpenings: notAsked('seatOpenings'),
  anchorsOnChain: notAsked('anchorsOnChain'),
  roundsOnChain: notAsked('roundsOnChain'),
  paidLeaves: notAsked('paidLeaves'),
  runsOutrun: notAsked('runsOutrun'),
  invitedSeats: notAsked('invitedSeats'),
  seatInvited: notAsked('seatInvited'),
  anchor: notAsked('anchor'),
  recoverAnchor: notAsked('recoverAnchor'),
  accountCallChain: notAsked('accountCallChain'),
  startStanding: notAsked('startStanding'),
  setNonceSecret: notAsked('setNonceSecret'),
  writeSecretCopy: notAsked('writeSecretCopy'),
  ...answers
});
