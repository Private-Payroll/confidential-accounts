/** The vault's two details circuits as a run is built with them, imported at once: a test need await nothing, where a browser
 * build loads the compiled contract only when it raises a run. */
import { pureCircuits as vaultCircuits } from 'vaults-contracts/vault';
import type { DetailsOfKind } from 'vaults-core/midnight/payout-tree.js';
import { detailsOfKind } from 'vaults-core/midnight/vault-details.js';

export const vaultDetails: DetailsOfKind = detailsOfKind(vaultCircuits);
