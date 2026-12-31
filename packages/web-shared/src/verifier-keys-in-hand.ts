import { createVerifierKey, type VerifierKey, ZKConfigProvider } from '@midnightntwrk/midnight-js-types';

/**
 * Verifier keys already in memory and checked, as Midnight.js asks for them when it builds. Any other file is refused.
 * `runtimeVersion` is the contract runtime the keys were compiled for, which Midnight.js reads before it builds.
 */
export class VerifierKeysInHand extends ZKConfigProvider<string> {
  constructor(
    private readonly keys: ReadonlyMap<string, Uint8Array>,
    private readonly runtimeVersion: string
  ) {
    super();
  }

  override getArtifactRuntimeVersion(): Promise<string> {
    return Promise.resolve(this.runtimeVersion);
  }

  async getVerifierKey(circuit: string): Promise<VerifierKey> {
    const key = this.keys.get(circuit);
    if (key === undefined) throw new Error(`no checked verifier key is held here for "${circuit}".`);
    return createVerifierKey(key);
  }

  getProverKey = (circuit: string): Promise<never> => this.notHeld('prover key', circuit);
  getZKIR = (circuit: string): Promise<never> => this.notHeld('circuit file', circuit);

  private notHeld(what: string, circuit: string): Promise<never> {
    return Promise.reject(
      new Error(`only verifier keys are held here, and the ${what} of "${circuit}" was asked for.`)
    );
  }
}
