/** The one name a vault goes by on every page and panel: the company's filed name, else its number in the company's list. */
import { useEffect, useState } from 'react';
import { useText } from 'vaults-ui';

import type { VaultRow } from '../adapters/company-rows.js';
import { readVaultName } from '../adapters/company-vaults-read.js';
import { OPENED, READ } from '../adapters/reads.js';
import { useSession } from '../session.js';
import { useCompanyRecords, useCompanyView } from './company-records.js';
import { isSame } from './same-question.js';

type Named = Pick<VaultRow, 'vault' | 'adopted' | 'retired'>;

/** The name the company filed for each of `rows` its account adopted or retired; null for any other, for one with none, and while it is read. */
function useFiledNames(rows: readonly Named[]): (vault: string) => string | null {
  const { person } = useSession();
  const view = useCompanyView();
  const [names, setNames] = useState<{ of: string | null; read: ReadonlyMap<string, string | null> }>({
    of: null,
    read: new Map()
  });
  const theirs = rows.flatMap((v) => (v.adopted === true || v.retired === true ? [v.vault.toLowerCase()] : []));
  /* The same vaults as the last drawing's stay the same value, so they are read again only when they change. */
  const [asked, setAsked] = useState(theirs);
  if (!isSame(asked, theirs)) setAsked(theirs);
  useEffect(() => {
    if (view === null || asked.length === 0) return undefined;
    let alive = true;
    void Promise.all(asked.map(async (v) => [v, await readVaultName(person.id, view, v)] as const)).then((read) => {
      if (alive) setNames({ of: person.id, read: new Map(read) });
    });
    return () => {
      alive = false;
    };
  }, [person.id, view, asked]);
  /* A vault keeps the name last read of it while the records are read again: a number in its place would look like another vault. */
  const now = names.of === person.id ? names.read : null;
  return (vault) => now?.get(vault.toLowerCase()) ?? null;
}

/** What each vault of the open company is called, or null for one its list does not hold. */
export function useVaultCalled(): (vault: string) => string | null {
  const t = useText();
  const { company } = useCompanyRecords();
  const rows = company?.of === OPENED.open && company.vaults.of === READ.read ? company.vaults.value : [];
  const filed = useFiledNames(rows);
  return (vault) => {
    const at = rows.findIndex((v) => v.vault.toLowerCase() === vault.toLowerCase());
    return at < 0 ? null : (filed(vault) ?? t('vaults.tile.name', { number: at + 1 }));
  };
}

/** A vault's name, or `number` for one the company's account never held, one with no name, and while it is being read. */
export function VaultName({ company, vault, number }: { company: string | null; vault: Named; number: number }) {
  const t = useText();
  const view = useCompanyView();
  const filed = useFiledNames(view?.company === company ? [vault] : []);
  return <>{filed(vault.vault) ?? t('vaults.tile.name', { number })}</>;
}
