/** The pay key a run was made with, and the refusal of an approval this device could not make again; no contract loaded. */
import type { Hex } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';

import type { RunMadeHere } from './what-this-device-made.js';

/** Why an approval was not built: this device could not make again what the proposal pays. */
export class NotMadeOnThisDevice extends RefusedBecause {
  constructor(why: string, options?: ErrorOptions) {
    super(why, 'Nothing was built or sent.', options);
    this.name = 'NotMadeOnThisDevice';
  }
}

/** The pay key of chain epoch `epoch` a run was made with, refused by name when this device holds none. */
export const payKeyMadeWith = (made: Pick<RunMadeHere, 'payKeys'>, epoch: number): Hex => {
  const key = made.payKeys[epoch];
  if (typeof key !== 'string')
    throw new NotMadeOnThisDevice(
      "This device does not hold the company's pay key this run was made under, so it cannot check this run."
    );
  return key.toLowerCase() as Hex;
};
