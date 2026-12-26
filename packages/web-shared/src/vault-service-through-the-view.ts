/** The company's vault route through a view of the company: the write is checked just before it, and the view forgets what it can change. */
import type { CompanyView } from './company-view.js';
import type { VaultService } from './vault-service.js';
import { marked } from './vault-service-doors.js';

/** The view the vault route follows: the step's current one. */
interface VaultView {
  current(): Pick<CompanyView<unknown>, 'write'>;
}

/** The vault route, through the company `held` views. */
export const vaultServiceThrough = (held: VaultView): VaultService => ({
  made: (vault) => marked(() => held.current().write([{ to: 'vault-made', vault }]))
});
