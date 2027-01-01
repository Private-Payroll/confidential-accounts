/** The projects the suite is split into, each with one line on what it tests; the checks' test job runs one per machine. */
export const PROJECTS: Record<string, string> = {
  'service-records': "the service's records, rosters, anchors and read grants",
  'service-signers': 'signer invitations, removals, threshold and key changes',
  'service-seating': 'seating people and signers; two devices on one proposal',
  'service-payments': 'payroll runs, one-off payments, vendors and legs',
  'service-core-and-scripts': "the service's chain and core code, and the build scripts",
  'wallet-actions-reads-runs': 'each wallet action reads the chain once as runs and payments grow',
  'wallet-actions-reads-scale': 'the same past 256 records, with more seats and batches',
  'wallet-actions-reads-setup': 'the same when a company is set up first',
  'wallet-actions-reads-removals': 'the same around removals, recovery and retired vaults',
  'wallet-actions-reads-roles': 'the same around role changes, read grants and invitations',
  'wallet-actions-reads-upkeep': 'the same around upkeep as the company grows',
  'wallet-actions-and-chain': "the other wallet actions, the wallet's chain code and its screens",
  'web-panels-reads-runs': 'each web panel reads once as runs and payments grow',
  'web-panels-reads-setup': 'each web panel reads once at the start',
  'web-screens-reads-runs': 'each web screen reads once as runs and payments grow',
  'web-screens-reads-past-256': 'each web screen reads once past 256 records',
  'web-screens-reads-seats': 'each web screen reads once at the start, with more seats and batches',
  'web-screens': 'the other web screens and components',
  'converter-page': "the token converter's page",
  packages: 'the shared libraries',
  'contracts-logic': "the contracts' rules, checked without real proofs"
};
