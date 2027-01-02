/** Where a vault stands, in one of a fixed set of words, as the page reads it off the chain. */

/** Every standing a vault can be shown in. */
export const VAULT = {
  /* The company's account adopted it, and its first secret is set. */
  held: 'held-by-committee',
  /* Not yet adopted, or adopted without its first secret. Going on with its set-up finishes it. */
  startOwed: 'start-owed',
  /* The chain shows the vault as the company's, and the service sent no record of it. */
  noRecord: 'no-record',
  /* The chain shows that the vault was first held by keys other than the company's. */
  notTheCompanys: 'not-the-companys',
  unknown: 'unknown'
} as const;
export type VaultStanding = (typeof VAULT)[keyof typeof VAULT];
