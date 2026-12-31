/** The companies a wallet that came back finds in its own registry entries. It says what was checked, never that a company is
 * genuine: the person compares its fingerprint. Nothing is kept here; the first act for a company keeps its account. */
import type { Identity } from 'midnight-identity/keys/derivation';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useText } from 'vaults-ui';

import { accountBuilding } from '../chain/account-builder-client.js';
import {
  liveRegistryReads,
  registryEntriesFound,
  type RegistryFind,
  type RegistryFinder
} from '../chain/private-registry-on-chain.js';
import { INDEXER_HTTP_URL, NETWORK } from '../config.js';

/** The find on this wallet's own network, through its own indexer and builder. */
export const liveFind: RegistryFinder = (identity) =>
  registryEntriesFound(identity, NETWORK, liveRegistryReads(NETWORK, INDEXER_HTTP_URL, accountBuilding()));

type Finding = { readonly of: 'reading' } | { readonly of: 'failed' } | RegistryFind;

/** The find, run once for `identity`. */
function useFound(identity: Identity, find: RegistryFinder): Finding {
  const [read, setRead] = useState<{ readonly identity: Identity; readonly found: Finding } | null>(null);
  useEffect(() => {
    let live = true;
    find(identity).then(
      (found) => {
        if (live) setRead({ identity, found });
      },
      () => {
        if (live) setRead({ identity, found: { of: 'failed' } });
      }
    );
    return () => {
      live = false;
    };
  }, [identity, find]);
  // What was found for another wallet is not this one's.
  return read?.identity === identity ? read.found : { of: 'reading' };
}

/** What the recovered wallet found in its registry entries, as the person reads it. */
export function CompaniesFoundAgain({
  identity,
  find
}: {
  readonly identity: Identity;
  readonly find: RegistryFinder;
}): ReactNode {
  const t = useText();
  const found = useFound(identity, find);
  if (found.of === 'reading')
    return (
      <p className="muted small" data-found-again="reading">
        {t('recover.found.reading')}
      </p>
    );
  if (found.of === 'failed')
    return (
      <p className="muted small" data-found-again="failed">
        {t('recover.found.failed')}
      </p>
    );
  if (found.of === 'no-registries')
    return (
      <p className="muted small" data-found-again="no-registries">
        {t('recover.found.no-registries', { network: found.network })}
      </p>
    );
  return (
    <section className="card" aria-label={t('recover.found.title')} data-found-again="read">
      <h2>{t('recover.found.title')}</h2>
      {found.companies.length === 0 && found.clashes.length === 0 && found.passedOver.length === 0 && (
        <p className="muted small">{t('recover.found.none')}</p>
      )}
      {found.companies.map((c) => (
        <div key={`${c.label}|${c.account}`} data-found-company={c.fingerprint}>
          <p>
            <strong>{c.fingerprint}</strong>
          </p>
          <p className="small">{t('recover.found.checked', { version: c.version })}</p>
        </div>
      ))}
      {found.companies.length > 0 && <p className="faint small">{t('recover.found.kept-on-first-use')}</p>}
      {found.clashes.map((c) => (
        <div key={c.label} data-found-clash={c.label}>
          <p className="warn-text small">{t('recover.found.clash')}</p>
          {c.accounts.map((a) => (
            <p key={a.account}>
              <strong>{a.fingerprint}</strong>
            </p>
          ))}
        </div>
      ))}
      {found.passedOver.length > 0 && <p className="muted small">{t('recover.found.passed-over')}</p>}
    </section>
  );
}
