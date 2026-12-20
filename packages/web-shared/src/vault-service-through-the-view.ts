/*
 * The company's vault routes through a view of the company: each write is checked once just before it and the view
 * forgets what it can change; a vault's chain and its payout state are read through the view.
 */
import type { CompanyView } from './company-view.js';
import type { VaultSend } from './records-source.js';
import type { VaultService } from './vault-service.js';
import { marked } from './vault-service-doors.js';

/** The view the vault routes follow: the step's current one. */
interface VaultView {
  current(): Pick<CompanyView<unknown>, 'write' | 'vaultChain' | 'payoutState'>;
}

/** A service answer, read as the type its route declares: the view keeps every answer as `unknown`. */
const answeredAs = <T>(answer: unknown): T =>
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one place a served answer is read as its route's type
  answer as T;

/** Every vault route, through the company `held` views. */
export const vaultServiceThrough = (held: VaultView): VaultService => {
  /* The route's own answer to a send, its refusal keeping the service's mark of whether anything was sent. */
  const sent = <T>(send: VaultSend, tx: string): Promise<T> =>
    marked(async () => answeredAs<T>((await held.current().write([{ to: 'vault-send', tx, calls: [send] }]))[0]));
  return {
    deploy: (tx) => sent({ act: 'deploy' }, tx),
    handover: (vault, tx) => sent({ act: 'handover', vault }, tx),
    chain: async (vault) =>
      answeredAs<Awaited<ReturnType<VaultService['chain']>>>(await held.current().vaultChain(vault)),
    deposit: (vault, tx) => sent({ act: 'deposit', vault }, tx),
    depositPublicly: (vault, tx) => sent({ act: 'public-deposit', vault }, tx),
    payoutState: async (vault) =>
      answeredAs<Awaited<ReturnType<VaultService['payoutState']>>>(await held.current().payoutState(vault)),
    payout: (vault, tx) => sent({ act: 'payout', vault }, tx),
    merge: (vault, tx) => sent({ act: 'merge', vault }, tx),
    payoutPublicly: (vault, tx) => sent({ act: 'public-payout', vault }, tx)
  };
};
