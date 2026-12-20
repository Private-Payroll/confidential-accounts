/** Refuses a run of the contract tests whose proving keys are not the ones this build compiled, unless declared keyless. */
import { refusalOfThisBuild } from './keys-on-disk.js';

export default function setup(): void {
  const refusal = refusalOfThisBuild();
  if (refusal !== null) throw new Error(refusal);
}
