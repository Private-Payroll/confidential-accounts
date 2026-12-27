import type { Channel } from 'midnight-identity/profile/channel';
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import { type AccountHolders, holdersAnswerFor, RecordsKeyRefused } from 'midnight-identity/profile/records-key';
import type { HoldersRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import { deployFromIndexerAt, fromIndexerAt, type HoldersOnChain, holdersOnChain } from '../chain/view-doors.js';
import { StatusAlert } from '../components/status.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL } from '../config.js';
import type { Consent } from '../framing.js';

/* Everything a holders answer carries is public on the chain and nothing is signed, so it is answered as soon as this
 * wallet's own read is in, with no press, locked or unseen; never from what the page or its server said. */

/** How this screen reads the account. Replaceable so a test can answer. */
export type HoldersReader = (
  account: AccountAddress,
  label: CompanyLabel,
  roles?: readonly string[]
) => Promise<HoldersOnChain>;

export const liveHoldersReader: HoldersReader = (account, label, roles) =>
  holdersOnChain(
    account,
    label,
    fromIndexerAt(INDEXER_HTTP_URL),
    deployFromIndexerAt(INDEXER_HTTP_URL),
    undefined,
    roles
  );

/** The indexer this wallet reads the chain through, handed back with every answer so the page reads its vaults there too. */
export const THIS_WALLETS_INDEXER = Object.freeze({ indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL });

type Stage = { of: 'reading' } | { of: 'sent' } | { of: 'refused'; says: string };

/** Why the read gives no answer, in the person's words. */
const why = (read: HoldersOnChain): string =>
  read.of === 'no-account'
    ? 'There is no company account at the address the page names.'
    : read.of === 'other-label'
      ? 'The account the page names is not this company’s.'
      : 'This wallet could not read the company’s account from the network. Try again in a minute.';

export function AnswerHolders({
  request,
  channel,
  consent,
  now = Date.now,
  readHolders = liveHoldersReader
}: {
  readonly request: HoldersRequest;
  readonly channel: Channel | null;
  readonly consent: Consent;
  readonly now?: () => number;
  readonly readHolders?: HoldersReader;
}): ReactNode {
  const [stage, setStage] = useState<Stage>({ of: 'reading' });
  /* The request this screen has already answered or refused: a page is answered once, however often consent changes. */
  const settled = useRef<HoldersRequest | null>(null);
  const allowed = consent.ok;
  useEffect(() => {
    if (!allowed || channel === null || settled.current === request) return undefined;
    let alive = true;
    void (async () => {
      const read = await readHolders(request.account, request.company, request.roles);
      if (!alive) return;
      if (read.of !== 'read') {
        settled.current = request;
        channel.refuse('unreadable');
        setStage({ of: 'refused', says: why(read) });
        return;
      }
      settled.current = request;
      try {
        const sent = channel.answer(
          holdersAnswerFor(
            request,
            read.holders as AccountHolders,
            now(),
            request.foundingSealed === undefined ? undefined : read.foundingSealed,
            THIS_WALLETS_INDEXER,
            read.roles
          )
        );
        setStage(
          sent === false
            ? { of: 'refused', says: 'This page had already been answered, so nothing more was sent.' }
            : { of: 'sent' }
        );
      } catch (e) {
        channel.refuse('unreadable');
        setStage({ of: 'refused', says: e instanceof RecordsKeyRefused ? e.message : 'Nothing has been handed back.' });
      }
    })();
    return () => {
      alive = false;
    };
  }, [allowed, channel, request, readHolders, now]);

  /* Before anything is answered, a page this wallet will not answer yet is said plainly; nothing is asked of the person. */
  if (!consent.ok && stage.of === 'reading') {
    return (
      <p className="m-0 text-sm text-muted-foreground" data-holders-waiting>
        {consent.says.charAt(0).toUpperCase() + consent.says.slice(1)}
      </p>
    );
  }
  if (stage.of === 'refused') {
    return (
      <StatusAlert tone="danger" title="This wallet could not say who holds the company">
        <p className="m-0" data-holders-refused>
          {stage.says}
        </p>
      </StatusAlert>
    );
  }
  return (
    <p className="m-0 text-sm text-muted-foreground" data-holders={stage.of}>
      {stage.of === 'sent'
        ? 'This wallet told the page who holds the company’s account, as it read it from the network. Nothing was signed.'
        : 'Reading who holds the company’s account from the network…'}
    </p>
  );
}
