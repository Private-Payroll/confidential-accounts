import { useEffect, useState } from 'react';
import { Badge, formatDate, useLanguage, useText } from 'vaults-ui';

import type { ActRefusal } from '../adapters/refusals.js';
import { approvalsNeededFor, type Company, type SeatBarRead } from '../adapters/session.js';
import { useSessionIfAny } from '../session.js';
import { creationOfCompany } from '../setup/creation-on-demand.js';

/** How the day a company started is written: in the person's language. */
const STARTED_ON = { dateStyle: 'medium' } as const;

/** How many of each company's signers must approve, as the person's own wallet reads it off the chain; empty until read,
 * and never the service's own number in its place. */
function useApprovalsNeeded(): ReadonlyMap<string, SeatBarRead> {
  const person = useSessionIfAny()?.person.id ?? null;
  const [needed, setNeeded] = useState<ReadonlyMap<string, SeatBarRead>>(new Map());
  useEffect(() => {
    if (person === null) return undefined;
    let alive = true;
    void approvalsNeededFor(person).then((n) => {
      if (alive) setNeeded(n);
    });
    return () => {
      alive = false;
    };
  }, [person]);
  return needed;
}

/** The one way a company is named in a list: the name this device holds, or "A company you started on <day>" from the
 * day the service lists its account as made; never empty. */
export function useCompanyName(): (company: { createdAt?: string }, name?: string | null) => string {
  const t = useText();
  const language = useLanguage();
  return (company, name = null) => {
    if (typeof name === 'string' && name.trim() !== '') return name;
    const made = new Date(company.createdAt ?? '');
    return Number.isNaN(made.getTime())
      ? t('company.started')
      : t('company.startedOn', { date: formatDate(made, language, STARTED_ON) });
  };
}

/** A company's words in the person's language: how many of its signers must approve of how many, once the chain says,
 * and why that figure is not shown. */
export function useCompanyWords(): { approvals: (c: Company) => string; why: (c: Company) => string } {
  const t = useText();
  const needed = useApprovalsNeeded();
  return {
    approvals: (c) => {
      const bar = needed.get(c.id);
      return bar === undefined
        ? t('switcher.signersOnly', { count: c.signers })
        : t('switcher.approvals', { needed: bar.needed, signers: c.signers });
    },
    why: (c) => {
      const bar = needed.get(c.id)?.because;
      return bar === undefined
        ? ''
        : bar === 'account'
          ? t('switcher.because.account')
          : bar === 'policy-bar'
            ? t('switcher.because.policyBar')
            : t('switcher.because.vault');
    }
  };
}

/** Whether the company's creation is not finished, as the creation adapter marks it; false until it has said, and for a
 * company it could not read. The adapter loads when first needed, so the first page does not carry it. */
function useNotFinished(company: string): boolean {
  const [marked, setMarked] = useState<{ readonly company: string; readonly notFinished: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    creationOfCompany(company).then(
      (creation) => {
        if (alive) setMarked({ company, notFinished: creation.mark !== null });
      },
      () => {
        /* a creation that cannot be read shows no mark */
      }
    );
    return () => {
      alive = false;
    };
  }, [company]);
  return marked?.company === company && marked.notFinished;
}

/** A company as the switcher and the landing page show it: its name or the word for it, why the name did not open here,
 * how many signers must approve once the wallet read it, and a badge while its creation is not finished. */
export function CompanyFacts({
  company,
  name = null,
  whyUnnamed = null,
  inList = false
}: {
  company: Company;
  name?: string | null;
  whyUnnamed?: ActRefusal | null;
  inList?: boolean;
}) {
  const words = useCompanyWords();
  const nameOf = useCompanyName();
  const t = useText();
  const notFinished = useNotFinished(company.id);
  /* Why the name did not open on this device, in the person's words; any other reason is said as an action that did not finish. */
  const unnamedBecause =
    whyUnnamed === null
      ? undefined
      : whyUnnamed === 'roster-not-believed'
        ? t('act.refused.rosterNotBelieved')
        : whyUnnamed === 'no-keys-here'
          ? t('act.refused.noKeysHere')
          : whyUnnamed === 'seat-kept-unread'
            ? t('act.refused.seatKeptUnread')
            : whyUnnamed === 'not-opened-yet'
              ? inList
                ? t('company.notOpenedYet.switcher')
                : t('company.notOpenedYet')
              : t('act.refused.didNotFinish');
  return (
    <span className="grid min-w-0 flex-1 text-start leading-tight">
      {name === null || name.trim() === '' ? (
        <span data-company-unnamed data-why={whyUnnamed ?? undefined}>
          {nameOf(company)}
        </span>
      ) : (
        <span className="font-medium" data-company-name>
          {name}
        </span>
      )}
      {unnamedBecause === undefined ? null : (
        <span className="whitespace-normal text-xs text-muted-foreground" data-unnamed-why>
          {unnamedBecause}
        </span>
      )}
      <span className="text-xs text-muted-foreground" data-approvals>
        {words.approvals(company)}
      </span>
      {words.why(company) === '' ? null : (
        <span className="text-xs text-muted-foreground" data-approvals-why>
          {words.why(company)}
        </span>
      )}
      {notFinished ? (
        <Badge variant="outline" className="mt-1 justify-self-start" data-not-finished>
          {t('company.notFinished')}
        </Badge>
      ) : null}
    </span>
  );
}
