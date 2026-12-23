/** The type each contract's generated module declares, for a reader in a browser, where the contracts' files are not. */
import table from '../contract-table.json' with { type: 'json' };

export const CONTRACT_NAMES: readonly string[] = Object.values(table).map(({ name }) => name);
