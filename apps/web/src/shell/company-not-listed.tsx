import { useEffect, useState } from 'react';
import { useText } from 'vaults-ui';

import { aCompanyIsNotListed } from '../adapters/company-not-listed.js';
import { tabStorage } from '../adapters/kept-skips.js';
import { useSession } from '../session.js';

/**
 * Says, in a list of the person's companies or a form that pays or invites for one, that one they hold a seat in is missing.
 * @param after what is read with the saved keys, after which they may say more than they did
 */
export function CompanyNotListed({ after }: { after: unknown }) {
  const t = useText();
  const { person, companies } = useSession();
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let alive = true;
    const listed = companies.map((c) => c.id);
    aCompanyIsNotListed(person.id, listed, tabStorage()).then(
      (is) => {
        if (alive) setMissing(is);
      },
      () => {
        /* the saved keys' code did not load, so nothing is known to be missing */
      }
    );
    return () => {
      alive = false;
    };
  }, [person.id, companies, after]);
  return missing ? (
    <p className="px-2 py-1.5 text-xs" role="status" data-company-not-listed>
      {t('company.notListed')}
    </p>
  ) : null;
}
