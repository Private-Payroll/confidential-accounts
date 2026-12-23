/** Puts the project token the built network's record asks for into the wallet's build, and no other network's token. */
import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';

const { networkRecord } = await import('vaults-core/core/networks.js').catch(sharedPackageNotBuilt);

/**
 * The build-time settings that carry `network`'s project token into the wallet; none for a network that asks for none.
 *
 * @throws Error naming the setting when the network asks for a token and it is empty, so no such wallet is built
 */
export function projectTokenSettings(
  network: string,
  setting: (name: string) => string | undefined
): Record<string, string> {
  const token = networkRecord(network).endpoints?.projectToken ?? null;
  if (token === null) return {};
  const value = setting(token.setting)?.trim();
  if (!value) {
    throw new Error(
      `this wallet is built for "${network}", which answers only a caller that names a project, ` +
        `and ${token.setting} is not set. Set it in the environment of the build or in the repository's .env.`
    );
  }
  return { [`import.meta.env.${token.setting}`]: JSON.stringify(value) };
}
