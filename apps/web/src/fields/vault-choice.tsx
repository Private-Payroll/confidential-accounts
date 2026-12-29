import { useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { mayPayOut, type VaultRow } from '../adapters/company-rows.js';
import { OPENED, READ } from '../adapters/reads.js';
import { useCompanyRecords } from '../records/company-records.js';
import { useVaultCalled } from '../records/vault-names.js';
import { CHOICE, type ChoiceStands, type Offered, useChosen } from './use-chosen.js';

const nameOf = (v: VaultRow): string => v.vault.toLowerCase();

export interface VaultChoice {
  readonly stands: ChoiceStands;
  /** The vault to pay from: the one chosen, only while the company's list still offers it; else empty. */
  readonly vault: string;
  /** What a control shows as chosen. */
  readonly value: string;
  readonly choose: (vault: string) => void;
  /** The vaults to choose from, each with what it is called; the one chosen alone while the list is not read. */
  readonly rows: readonly { readonly value: string; readonly vault: string; readonly called: string | null }[];
  /** What the vault chosen was last called on this form, or null for none chosen. */
  readonly called: string | null;
  /** Why the vault chosen cannot be paid from now, or null. */
  readonly problem: string | null;
}

/**
 * The vault a payment or a run is paid from, chosen among those of the open company that can pay out.
 * @param opened the vault the form was opened for, if any
 */
export function useVaultChoice(opened?: string): VaultChoice {
  const t = useText();
  const { company } = useCompanyRecords();
  const vaults = company?.of === OPENED.open ? company.vaults : null;
  const offered: Offered<VaultRow> =
    company === null
      ? null
      : vaults?.of === READ.read
        ? { of: READ.read, value: vaults.value.filter(mayPayOut) }
        : { of: READ.unreadable };
  const choice = useChosen(offered, nameOf, opened === undefined ? {} : { first: opened.toLowerCase() });
  const vaultCalled = useVaultCalled();
  const calledNow = choice.seen === null ? null : vaultCalled(choice.seen.vault);
  /* A vault gone from the list has no name there any more, so what it was called is kept to say which one went. */
  const [kept, setKept] = useState<{ readonly of: string; readonly called: string } | null>(null);
  if (choice.seen !== null && calledNow !== null && (kept?.of !== choice.seen.vault || kept.called !== calledNow))
    setKept({ of: choice.seen.vault, called: calledNow });
  const called = calledNow ?? (kept !== null && kept.of === choice.seen?.vault ? kept.called : null);
  const shown = offered?.of === READ.read ? offered.value : choice.seen === null ? [] : [choice.seen];
  return {
    stands: choice.stands,
    vault: choice.stands === CHOICE.chosen && choice.seen !== null ? choice.seen.vault : '',
    value: choice.value,
    choose: choice.choose,
    rows: shown.map((v) => ({
      value: nameOf(v),
      vault: v.vault,
      called: v === choice.seen ? called : vaultCalled(v.vault)
    })),
    called,
    problem:
      choice.stands === CHOICE.gone
        ? t('chosen.vault.gone', { vault: called ?? t('oneOff.vault.unnamed') })
        : choice.stands === CHOICE.unread
          ? t('chosen.vault.unread')
          : null
  };
}

/** The press that reads the company again, beside a list that could not be read. */
export function ReadAgain() {
  const t = useText();
  const { reload } = useCompanyRecords();
  return (
    <div>
      <Button type="button" size="sm" variant="outline" data-action="read-again" onClick={reload}>
        {t('records.readTheLatestAgain')}
      </Button>
    </div>
  );
}
