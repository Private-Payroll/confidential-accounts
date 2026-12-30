import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import type { Company } from '../adapters/company-records.js';
import type { PageView } from '../adapters/filing-judge.js';
import { OPENED } from '../adapters/reads.js';
import type { ActRefusal } from '../adapters/refusals.js';
import { type CompanyNames, companyNamesFor, NO_NAMES } from '../adapters/session.js';
import { FAULT, Fault } from '../faults.js';
import { VIEWS } from '../pages.js';
import { useAddress } from '../router.js';
import { useSession } from '../session.js';

/* The code that opens a company's records, loaded the first time the frame asks for them rather than with the page. */
const reader = () => import('../adapters/company-records.js');
/* The code that opens the company's view, loaded with it. */
const views = () => import('../adapters/filing-judge.js');

/** The shown company's records, read once through one view for every page and tile that shows them, and read again when a page asks,
 * when the person moves to another page, and when their wallet releases the company's key or has acted on the company. */
export interface Records {
  /** The shown company's records; null while they are read, or when no company is shown. */
  company: Company | null;
  /** The shown company's view for this opening of the page; null until it is open, or when no company is shown. */
  view: PageView | null;
  /** Each company's name that this tab can open, by id, and why each other company's did not open. */
  names: CompanyNames;
  /** Read everything again. */
  reload: () => void;
  /** Open the keys saved for the person with their account, then read again; null when it worked, or why it did not. */
  openKeys: () => Promise<ActRefusal | null>;
}

const RecordsContext = createContext<Records | null>(null);

export function CompanyRecordsProvider({ children }: { children?: ReactNode }) {
  const { person, company: shown, viewer } = useSession();
  const reads = viewer.view === VIEWS.company && shown !== null;
  const place = useAddress();
  const [read, setRead] = useState<{ readonly of: object; readonly company: Company } | null>(null);
  const [names, setNames] = useState<CompanyNames>(NO_NAMES);
  const [asked, setAsked] = useState(0);
  const [renewed, setRenewed] = useState(0);
  const [opened, setOpened] = useState<{ readonly of: object; readonly view: PageView } | null>(null);
  const reload = useCallback(() => setAsked((n) => n + 1), []);
  /* What is read is of one person, company and ask: of any other it is handed to nobody, not even for one drawing. */
  const reading = useMemo(() => ({ person: person.id, shown, asked }), [person.id, shown, asked]);
  const opening = useMemo(() => ({ reading, place, renewed }), [reading, place, renewed]);

  /* In the other view nothing of a company is kept, so coming back reads it afresh. */
  if (!reads && read !== null) setRead(null);

  /* The names are read with the company when it is read afresh. */
  useEffect(() => {
    let alive = true;
    void companyNamesFor(person.id).then((n) => {
      if (alive) setNames(n);
    });
    return () => {
      alive = false;
    };
  }, [person.id, shown, reads, asked]);

  /* One view for each opening of a page. It ends with the opening, and at once when the key is released, an action has run on
   * the company or the sign-in changes; the page then opens another, unless the sign-in ended. */
  useEffect(() => {
    if (!reads) return undefined;
    let alive = true;
    let close: (() => void) | null = null;
    void Promise.all([views(), reader()]).then(([{ openViewOf, watchViewEndsFor, ENDED }, { readCompany }]) => {
      if (!alive) return;
      const mine = openViewOf(shown);
      const stop = watchViewEndsFor(shown, (why, again) => {
        mine.end(why);
        if (again) setRenewed((n) => n + 1);
        else setOpened(null);
      });
      close = () => {
        stop();
        mine.end(ENDED.movedOn);
      };
      setOpened({ of: opening, view: mine });
      void readCompany(person.id, mine).then((c) => {
        if (alive) setRead({ of: reading, company: c });
      });
    });
    return () => {
      alive = false;
      close?.();
    };
  }, [person.id, shown, reads, reading, opening]);

  const openKeys = useCallback(async (): Promise<ActRefusal | null> => {
    const r = await (await reader()).openWithYourAccount(person.id);
    reload();
    return r.of === 'done' ? null : r.why;
  }, [person.id, reload]);

  const company = reads && read?.of === reading ? read.company : null;
  const view = reads && opened?.of === opening ? opened.view : null;
  const value = useMemo<Records>(
    () => ({ company, view, names, reload, openKeys }),
    [company, view, names, reload, openKeys]
  );
  return <RecordsContext.Provider value={value}>{children}</RecordsContext.Provider>;
}

/** The shown company's records, for a page of the company view. */
export function useCompanyRecords(): Records {
  const records = useContext(RecordsContext);
  /* The frame of a signed-in person always provides them. */
  if (records === null) throw new Fault(FAULT.noCompanyRecords);
  return records;
}

/** The shown company's view for this opening of the page; null until it is open, and once it has ended until the next is. */
export function useCompanyView(): PageView | null {
  const { view } = useCompanyRecords();
  return view !== null && view.ended === null ? view : null;
}

/** The records when they are open, or null. */
export const openRecords = (company: Company | null) => (company?.of === OPENED.open ? company : null);
