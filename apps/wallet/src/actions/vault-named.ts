/**
 * How a window names a vault: by the name the page gives and the name in the company's records, never by its address.
 * Nobody can compare an address, and money sent to it by hand would be lost.
 */
import type { ActIntent } from 'midnight-identity/profile/request';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { vaultInfoHere, type VaultInfoRead, vaultInfoRecordsRead } from 'vaults-web-shared/vault-info-here.js';

import type { CompanyReach } from './company-reach.js';
import type { ShownLine, Words } from './definition.js';
import { ActionStopped } from './run.js';

/**
 * The vault's name as the page gave it, shown before the passkey. `checked` when the action will compare it with the
 * company's own name and ask the person if they differ.
 */
export const vaultCalled = (intent: ActIntent, checked = false): ShownLine => {
  const called = intent.fields['called'];
  const line = `act.vault.shown.${called === undefined ? 'not-called' : 'called'}${checked ? '-checked' : ''}`;
  return { key: line, ...(called === undefined ? {} : { values: { name: called } }), from: 'page' };
};

/** The vault's name as the company's records hold it, opened with the company's keys. Never a refusal: a vault with no
 * name filed, or one this wallet cannot read, is said to be that. */
export const vaultNameHere = async (r: CompanyReach, vault: string): Promise<VaultInfoRead> => {
  try {
    const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
    return await vaultInfoHere(
      { companyKeys: r.companyKeys, records: vaultInfoRecordsRead(r.accountId, judge, readsJoinedIn(r.stepView)) },
      vault
    );
  } catch (e) {
    if (e instanceof ActionStopped) throw e;
    return { state: 'unread', why: messageOf(e), version: null };
  }
};

/** The line saying what the company's records call the vault, for a question the person answers with Confirm. */
export const vaultNamedLine = (named: VaultInfoRead): Words =>
  named.state === 'named'
    ? { key: 'act.vault.confirm.named', values: { name: named.name } }
    : { key: named.state === 'none' ? 'act.vault.confirm.no-name' : 'act.vault.confirm.name-unread' };

/** What the person confirms of the vault's name: nothing when the company's records call it as the page did. */
export const vaultNameToConfirm = async (r: CompanyReach, vault: string, intent: ActIntent): Promise<Words[]> => {
  const named = await vaultNameHere(r, vault);
  return named.state === 'named' && named.name === intent.fields['called'] ? [] : [vaultNamedLine(named)];
};
