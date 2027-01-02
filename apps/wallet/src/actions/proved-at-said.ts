/** What a removal's window says of the proof server the company's payments are made with: which, who chose it, and what follows. */
import { provingServiceNamed } from 'vaults-core/midnight/company-prover-record.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { companyProverHere } from 'vaults-web-shared/company-prover-here.js';

import { NETWORK } from '../config.js';
import type { CompanyReach } from './company-reach.js';
import type { Words } from './definition.js';

/** How long the choice is waited for: a service that is slow or silent never holds up a removal. */
const READ_WITHIN_MS = 15_000;

/**
 * The line for the removal of `leaf`, the chooser named from the company's list of signers; none where no service is in
 * force. One that could not be read says so, and the removal goes on.
 */
export async function provedAtSaid(
  r: CompanyReach,
  leaf: string,
  signers: readonly { readonly leafCommitment?: string | null; readonly name?: string }[],
  withinMs = READ_WITHIN_MS
): Promise<Words[]> {
  const read = await withinItsTime(companyProverHere(r), withinMs, () => null);
  if (read === null || read.unread !== null) return [{ key: 'act.remove-signer.confirm.proved-at-unread' }];
  const { inForce } = read;
  if (inForce === null || inForce.choice.prover === 'device') return [];
  const { choice, seat } = inForce;
  const chooser = signers.find((x) => String(x.leafCommitment ?? '').toLowerCase() === seat.toLowerCase())?.name;
  const ends = choice.prover === 'own' || seat.toLowerCase() === leaf.toLowerCase();
  const values = {
    service: provingServiceNamed(choice, NETWORK).name,
    ...(chooser === undefined ? {} : { name: chooser })
  };
  const key = `act.remove-signer.confirm.proved-at-${ends ? 'ends' : 'stays'}`;
  return [{ key: chooser === undefined ? `${key}-unnamed` : key, values }];
}
