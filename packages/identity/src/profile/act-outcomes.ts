/** The outcome shapes several actions share: what an upkeep and a change of the vault secrets tell the page. */

/** What a seat action's upkeep says it did: all done, or some left for the next action; and how many records it anchored. */
export const UPKEEP_OUTCOME = Object.freeze({ upkeep: 'code' as const, anchored: 'count' as const });

/** What changing the vault secrets tells the page: how many vaults ended in each state, never which. */
export const VAULTS_CHANGED_OUTCOME = Object.freeze({
  vaultsRotated: 'count' as const,
  vaultsAwaiting: 'count' as const,
  vaultsOwed: 'count' as const,
  vaultsWaiting: 'count' as const,
  vaultsNotChanged: 'count' as const
});

/** What an act that pays tells the page of a proving service: 1 while one holds a payment not seen landed and could still send it itself, 0 once none does. Absent, none was given any. */
export const HELD_BY_A_SERVICE_OUTCOME = Object.freeze({ heldByAService: 'count' as const });
