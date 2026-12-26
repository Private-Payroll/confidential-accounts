import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Button, Section, SectionRow, Tooltip, TooltipContent, TooltipTrigger, useText } from 'vaults-ui';

import { CreateVault } from '../actions/create-vault.js';
import { VAULT, type VaultRow, type VaultStanding } from '../adapters/company-rows.js';
import { firstHeldByOthers } from '../adapters/company-vaults-read.js';
import { HOME } from '../pages.js';
import { go } from '../router.js';
import { useSession } from '../session.js';
import { startSetupAt } from '../setup/asked.js';
import type { StepId, StepProps } from '../setup/step-ids.js';
import { usePanel } from '../shell/right-panel.js';
import { useCompanyRecords, useCompanyView } from './company-records.js';
import { isSame } from './same-question.js';
import { VaultName } from './vault-names.js';

/* A vault waiting on something, and the actions that open in the right-hand panel and leave the page where it was:
 * creating a vault, and carrying its set-up on. */

/** What a pending vault's pill does when pressed: carry its set up on, or nothing, and only say why. */
const DOES = { start: 'start', explain: 'explain' } as const;
type Does = (typeof DOES)[keyof typeof DOES];

/** The standings a vault is pending in, each with what its pill does. Any other standing is not pending. */
const PENDING: Partial<Record<VaultStanding, Does>> = {
  /* Held by the super admins and not set up: any signer carries it on from their own device, approving what is theirs to approve. */
  [VAULT.startOwed]: DOES.start,
  /* Carrying it on has the service record it. */
  [VAULT.noRecord]: DOES.start,
  [VAULT.notTheCompanys]: DOES.explain
};

/** What a vault's pill does, or undefined for one not pending: a retired vault with no record is not carried on. */
const doesFor = (v: Pick<VaultRow, 'standing' | 'retired'>): Does | undefined =>
  v.retired === true && v.standing === VAULT.noRecord ? undefined : PENDING[v.standing];

/** Whether a vault is pending. */
export const isPending = (v: Pick<VaultRow, 'standing' | 'retired'>): boolean => doesFor(v) !== undefined;

/** Where a vault stands, in words: for a pending vault, the explanation its pill shows. */
export function useStandingSays(): (vault: Pick<VaultRow, 'standing' | 'retired'>) => string {
  const t = useText();
  const says: Record<VaultStanding, string> = {
    [VAULT.held]: t('vaults.standing.held'),
    [VAULT.startOwed]: t('vaults.standing.startOwed'),
    [VAULT.unknown]: t('vaults.standing.unknown'),
    [VAULT.noRecord]: t('vaults.standing.noRecord'),
    [VAULT.notTheCompanys]: t('vaults.standing.notTheCompanys')
  };
  /* A retired vault takes nothing in and pays nothing out, however well it was once set up. */
  return ({ standing, retired }) => (retired === true ? t('vaults.standing.retired') : says[standing]);
}

/** The actions a vault's page and the vaults page open in the right-hand panel. `inPanel` opens a component there, given
 * the way to the step that makes it possible and what to read again after it. */
export function useVaultActions() {
  const t = useText();
  const panel = usePanel();
  const { reload } = useCompanyRecords();
  /* A step that makes an action possible is taken in the setup wizard, open at that step. */
  const leadTo = (step: StepId): void => {
    panel.close();
    startSetupAt(step);
    go(HOME.setup);
  };
  const inPanel = (title: string, body: (props: StepProps) => ReactNode): void =>
    panel.open({ title, body: body({ leadTo, onChanged: reload }) });
  return {
    inPanel,
    start: (vault: string): void =>
      inPanel(t('createVault.finishStart'), (props) => <CreateVault {...props} starting={vault} />),
    /* A retired vault holding money, adopted again under the company's record of the retire that retired it. */
    adoptAgain: (vault: string, retired: string): void =>
      inPanel(t('vault.adoptAgain'), (props) => <CreateVault {...props} starting={vault} retired={retired} />)
  };
}

/** What pressing a pending vault's pill, or its row's button, runs; null when it only says why. */
function actionOf(does: Does, actions: ReturnType<typeof useVaultActions>, vault: string): (() => void) | null {
  return does === DOES.start ? () => actions.start(vault) : null;
}

/** The vaults as they are listed: one whose set-up is owed, and which other keys held first, is listed as
 * one the company cannot use, never as one to finish. */
function useAsFirstHeld<V extends Pick<VaultRow, 'vault' | 'standing' | 'retired'>>(rows: readonly V[]): readonly V[] {
  const view = useCompanyView();
  const [others, setOthers] = useState<{ of: readonly unknown[]; vaults: readonly string[] }>({ of: [], vaults: [] });
  const owedNow = rows.flatMap((v) => (doesFor(v) === DOES.start ? [v.vault] : []));
  /* The same list as the last drawing's stays the same value, so the chain is asked again only for another one. */
  const [owed, setOwed] = useState(owedNow);
  if (!isSame(owed, owedNow)) setOwed(owedNow);
  useEffect(() => {
    if (view === null || owed.length === 0) return undefined;
    let alive = true;
    void Promise.all(owed.map((vault) => firstHeldByOthers(view, vault))).then((held) => {
      if (alive) setOthers({ of: [view, owed], vaults: owed.filter((_, i) => held[i]) });
    });
    return () => {
      alive = false;
    };
  }, [view, owed]);
  if (!isSame(others.of, [view, owed])) return rows;
  return rows.map((v) => (others.vaults.includes(v.vault) ? { ...v, standing: VAULT.notTheCompanys } : v));
}

/** The Pending pill: hovering or focusing it says why the vault waits; pressing it opens what the vault waits on, or shows
 * why on a touch screen. It is drawn inside the tile's link, so pressing it does not follow the link. */
export function PendingPill({ vault: listed }: { vault: Pick<VaultRow, 'vault' | 'standing' | 'retired'> }) {
  const vault = useAsFirstHeld([listed])[0]!;
  const t = useText();
  const says = useStandingSays();
  const actions = useVaultActions();
  const [open, setOpen] = useState(false);
  const does = doesFor(vault);
  if (does === undefined) return null;
  const run = actionOf(does, actions, vault.vault);
  const press = (e: { preventDefault: () => void; stopPropagation: () => void }): void => {
    e.preventDefault();
    e.stopPropagation();
    if (run === null) setOpen((o) => !o);
    else run();
  };
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Badge asChild variant="destructive">
          <button type="button" onClick={press} data-pending={vault.standing} data-does={does}>
            {t('vaults.pending')}
          </button>
        </Badge>
      </TooltipTrigger>
      <TooltipContent>{says(vault)}</TooltipContent>
    </Tooltip>
  );
}

/** What is pending on the company's vaults: a row for each, with why, and the action that finishes it where there is one.
 * Not drawn when none is. */
export function VaultsPending({ rows: listed }: { rows: readonly VaultRow[] }) {
  const rows = useAsFirstHeld(listed);
  const t = useText();
  const says = useStandingSays();
  const actions = useVaultActions();
  const { company } = useSession();
  const pending = rows.map((v, i) => ({ v, number: i + 1 })).filter(({ v }) => isPending(v));
  if (pending.length === 0) return null;
  return (
    <Section title={t('vaults.pending')} count={pending.length} empty={null} data-part="vaults-pending">
      {pending.map(({ v, number }) => {
        const does = doesFor(v)!;
        const run = actionOf(does, actions, v.vault);
        return (
          <SectionRow
            key={v.vault}
            data-pending-vault={v.vault}
            actions={
              run === null ? undefined : (
                <Button variant="outline" size="sm" onClick={run} data-action="finish-start">
                  {t('createVault.finishStart')}
                </Button>
              )
            }
          >
            <span className="font-medium">
              <VaultName company={company} vault={v} number={number} />
            </span>
            <span className="text-muted-foreground">{says(v)}</span>
          </SectionRow>
        );
      })}
    </Section>
  );
}
