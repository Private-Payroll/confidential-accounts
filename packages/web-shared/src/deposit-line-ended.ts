/**
 * Ends the journal line of a private deposit this device never handed over, so no check of the vault says that a
 * deposit which cannot land is on its way.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { endDepositNeverHandedOver } from 'vaults-core/midnight/vault-journal.js';

import type { KeptOnThisDevice } from './in-flight-on-this-device.js';
import type { PoolDoors } from './vault-doors.js';

/** What ending a line needs: the vault's records, this device's seat, the signers, and its deposits kept on their way. */
type DepositDoors = Pick<PoolDoors, 'records' | 'me' | 'signers'> & {
  readonly inFlight: Pick<KeptOnThisDevice<unknown>, 'forget'>;
};

/**
 * The deposit was not sent, and its journal line could not be marked so: says what stopped it (`cause`), and that until
 * the line's window passes a check of the vault may still say it is on its way.
 */
export class DepositLineNotEnded extends Error {
  constructor(
    readonly stopped: Error,
    why: string
  ) {
    super(
      `${stopped.message.replace(/\s*$/u, '')} This deposit's line in the vault's deposit journal could not be marked as ` +
        `never sent (${why}), so until its window passes a check of this vault may say it is still on its way. It was not ` +
        'sent and cannot arrive.',
      { cause: stopped }
    );
    this.name = 'DepositLineNotEnded';
  }
}

/** Forgotten as in flight. A failure to forget is not a failure of the deposit: the next look finds it settled again. */
export const letGo = async (doors: DepositDoors, vault: Hex, claim: string): Promise<void> => {
  await doors.inFlight.forget(vault, claim).catch(() => {
    /* the next look settles it again, and finds nothing to do */
  });
};

/**
 * A deposit this device never handed over to be sent: its claim here, if it took one, is let go, and its line in the
 * vault's deposit journal is marked ended, so no check says a deposit that cannot land is on its way.
 */
export const neverHandedOver = async (
  doors: DepositDoors,
  vault: Hex,
  nonce: string,
  stopped: Error,
  claim?: string
): Promise<Error> => {
  if (claim !== undefined) await letGo(doors, vault, claim);
  try {
    await endDepositNeverHandedOver(
      doors.records('deposit-journal'),
      vault,
      { id: doors.me.signerId, wrappingSecret: doors.me.wrappingSecret },
      doors.signers,
      nonce
    );
    return stopped;
  } catch (e) {
    return new DepositLineNotEnded(stopped, e instanceof Error ? e.message : String(e));
  }
};

/**
 * Lets go of a deposit the chain shows never landed, and marks its journal line ended. If the line cannot be marked, it
 * reads as still able to arrive until its window passes.
 */
export const overOnItsLine = async (doors: DepositDoors, vault: Hex, nonce: string, claim: string): Promise<void> => {
  await neverHandedOver(doors, vault, nonce, new Error('this deposit never landed.'), claim);
};

/**
 * One step between filing a deposit's line and handing it over: its answer, or, when it throws, the line ended and any
 * claim let go before the failure is thrown on.
 */
export const endedIfItThrows = async <T>(
  doors: DepositDoors,
  vault: Hex,
  nonce: string,
  step: () => Promise<T>,
  claim?: string
): Promise<T> => {
  try {
    return await step();
  } catch (e) {
    throw await neverHandedOver(doors, vault, nonce, e instanceof Error ? e : new Error(String(e)), claim);
  }
};
