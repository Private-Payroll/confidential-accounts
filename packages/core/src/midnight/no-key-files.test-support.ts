/** A contract's key files for a test that builds nothing from them: each kind asked for is refused by name. */
import { ZKConfigProvider } from '@midnightntwrk/midnight-js-types';

const refused = (what: string) => (): Promise<never> =>
  Promise.reject(new Error(`this test hands no key files, and was asked for ${what}`));

export class NoKeyFiles<K extends string> extends ZKConfigProvider<K> {
  getZKIR = refused("a circuit's ZKIR");
  getProverKey = refused('a prover key');
  getVerifierKey = refused('a verifier key');
}

export const NO_KEY_FILES: ZKConfigProvider<string> = new NoKeyFiles<string>();
