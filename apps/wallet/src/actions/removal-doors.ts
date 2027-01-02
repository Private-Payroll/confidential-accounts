/** The wallet's doors for a removal, for the act that removes a signer and for the upkeep that finishes one. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { payKeyCircuitsHere } from 'vaults-core/midnight/pay-key-commitment.js';
import { directoryChangeFiledHere } from 'vaults-web-shared/anchored-on-the-way-in.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import type { RemovalDoors } from 'vaults-web-shared/signer-removed-on-device.js';
import { attestedIn, leaversStatementIn } from 'vaults-web-shared/vault-page-doors.js';

import { admittedSeatsHere, approversHere, runsOutrunHere } from './approvers-here.js';
import { governanceDoorsFor } from './company-doors-of-the-step.js';
import type { CompanyReach } from './company-reach.js';
import type { Handed } from './hand-over-in-the-wallet.js';
import { anchorDoorsIn } from './upkeep-anchor-doors.js';
import { rotationDoorsIn } from './upkeep-rotation-doors.js';

/**
 * What a removal reads and sends through: everything a change of signers uses, plus the leaving seat's statement, the
 * directory's change and its anchor, and the change of the company key. Each send sets `handed.over`.
 */
export function removalDoorsFor(
  r: CompanyReach,
  sleep: (ms: number) => Promise<void>,
  handed: Handed,
  o: { readonly waitMs?: number; readonly everyMs?: number } = {}
): RemovalDoors {
  let anchor: ReturnType<typeof anchorDoorsIn> | null = null;
  const anchored = () => (anchor ??= anchorDoorsIn(r));
  let rotation: ReturnType<typeof rotationDoorsIn> | null = null;
  const rotating = () => (rotation ??= rotationDoorsIn(r));
  return {
    ...governanceDoorsFor(r, sleep, handed, o),
    /*
     * The approvers of each vault are counted against every open run, at the raise, at each approval and at the
     * carrying out.
     */
    approvers: () => approversHere(r, () => runsOutrunHere(r), { removal: true }),
    admittedSeats: () => admittedSeatsHere(r),
    leaversStatement: async (seat) => leaversStatementIn(attestedIn(await r.roster()), seat, r.label, r.account),
    directoryChange: async (change, signedFor) => {
      handed.over = true;
      return directoryChangeFiledHere(await anchored(), change, signedFor);
    },
    anchorDirectory: async () => {
      handed.over = true;
      return anchorTheRecordsHere(await anchored());
    },
    companyKey: {
      filings: async () => (await rotating()).filings(),
      served: async () => (await rotating()).served(),
      payKeyOpened: async (copy, ask) => (await rotating()).payKeyOpened(copy, ask),
      payKeyCircuits: payKeyCircuitsHere,
      account: r.account.toLowerCase() as Hex,
      onChain: async () => (await rotating()).onChain(),
      waiting: async () => (await rotating()).waiting!(),
      admitted: async () => (await rotating()).admitted!(),
      revoked: async () => (await rotating()).revoked(),
      file: async (change, signedFor) => {
        handed.over = true;
        return (await rotating()).file(change, signedFor);
      }
    }
  };
}
