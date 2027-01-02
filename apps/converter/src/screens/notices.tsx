/**
 * What the form says before anything is typed: unfinished payments, what the wallet could not read, and what stops a
 * payment.
 */
import { Button } from 'vaults-ui/components/button';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';

import { Note } from '../components/parts.js';
import type { Unfinished } from '../conversion.js';
import type { ConnectStop, Conversion, Way } from '../wallets/wallet.js';
import type { FormFacts } from './form-state.js';
import { named, startedAt } from './payment-words.js';
import type { TokenRow, TokenRows, Tokens } from './tokens-view.js';

export interface NoticeActions {
  /** The name of the network the page is built for. */
  readonly network: string;
  readonly onTryAgain: () => void;
  readonly onOpenWallet: (() => void) | null;
  readonly onTurnIn: () => void;
  readonly onPick: () => void;
}

export function UnfinishedNotice({
  conversion,
  tokens,
  onCheck
}: {
  conversion: Conversion;
  tokens: Tokens;
  onCheck: (conversion: Conversion) => void;
}) {
  const t = useText();
  const language = useLanguage();
  const what = t(`what.${conversion.way}`, { ...named(conversion, tokens, language, t) });
  return (
    <Note
      tone="warn"
      title={t('note.unfinished.title')}
      action={<Button onClick={() => onCheck(conversion)}>{t('note.unfinished.check')}</Button>}
    >
      <p className="wrap-anywhere">
        {t('note.unfinished.body', { what, when: startedAt(conversion.startedAt, language, t) })}
      </p>
    </Note>
  );
}

export function RecordNotice({ unfinished }: { unfinished: Unfinished }) {
  const t = useText();
  if (unfinished.of === 'not-read')
    return (
      <Note tone="bad" title={t('note.records.title')}>
        <p>{t('note.records.body')}</p>
      </Note>
    );
  if (unfinished.of !== 'read' || unfinished.notRead.length === 0) return null;
  return (
    <Note tone="warn" title={t('note.record.title')}>
      <p>{t('note.record.body')}</p>
    </Note>
  );
}

function StopNotice({ stop, network, onTryAgain }: { stop: ConnectStop; network: string; onTryAgain: () => void }) {
  const t = useText();
  const again = (
    <Button variant="outline" onClick={onTryAgain}>
      {t('note.try-again')}
    </Button>
  );
  if (stop === 'other-network')
    return (
      <Note tone="warn" title={t('note.network.title')} action={again}>
        <p>{t('note.network.body', { network })}</p>
      </Note>
    );
  if (stop === 'network-not-reached')
    return (
      <Note tone="bad" title={t('note.offline.title')} action={again}>
        <p>{t('note.offline.body')}</p>
      </Note>
    );
  return (
    <Note tone="warn" action={again}>
      <p>{t(`connect.${stop}`)}</p>
    </Note>
  );
}

function SideNotice({ way, rows, actions }: { way: Way; rows: TokenRows; actions: NoticeActions }) {
  const t = useText();
  if (!rows.read)
    return (
      <Note
        tone="warn"
        action={
          <Button variant="outline" onClick={actions.onTryAgain}>
            {t('note.try-again')}
          </Button>
        }
      >
        <p>{t(`note.not-read.${way === 'in' ? 'public' : 'private'}`)}</p>
      </Note>
    );
  if (rows.rows.length > 0) return null;
  if (way === 'back')
    return (
      <Note
        title={t('note.nothing-private.title')}
        action={
          <>
            <Button variant="outline" onClick={actions.onTurnIn}>
              {t('note.nothing-private.make')}
            </Button>
            <Button variant="outline" onClick={actions.onPick}>
              {t('note.nothing-private.paste')}
            </Button>
          </>
        }
      >
        <p>{t('note.nothing-private.body')}</p>
      </Note>
    );
  if (!rows.nightHeld) return null;
  return (
    <Note
      title={t('note.only-night.title')}
      action={
        actions.onOpenWallet === null ? undefined : (
          <Button variant="outline" onClick={actions.onOpenWallet}>
            {t('note.only-night.open')}
          </Button>
        )
      }
    >
      <p>{t('note.only-night.body')}</p>
    </Note>
  );
}

function TokenNotice({ row }: { row: TokenRow | undefined }) {
  const t = useText();
  if (row === undefined || row.listed?.verified === true) return null;
  if (row.listed === null)
    return (
      <Note tone="warn" title={t('picker.unknown.title')}>
        <p>{t('note.unknown-form')}</p>
      </Note>
    );
  const { symbol } = row.listed;
  return (
    <Note tone="warn" title={t('note.unverified.title', { symbol })}>
      <p>{t('note.unverified.body', { symbol })}</p>
    </Note>
  );
}

function DustNotice({ way, actions }: { way: Way; actions: NoticeActions }) {
  const t = useText();
  return (
    <Note
      tone="warn"
      title={t('note.dust.title')}
      action={
        <Button variant="outline" onClick={actions.onTryAgain}>
          {t('note.dust.again')}
        </Button>
      }
    >
      <p>{t('note.dust.body', { fee: way === 'in' ? '0.3' : '0.5' })}</p>
    </Note>
  );
}

/** At most one note about the wallet, and one about the token chosen. */
export function FormNotices({ facts, actions }: { facts: FormFacts; actions: NoticeActions }) {
  const { seen, rows, way, row, closed } = facts;
  if (closed === 'unfinished' || closed === 'unread') return null;
  if (seen.stop !== null)
    return <StopNotice stop={seen.stop} network={actions.network} onTryAgain={actions.onTryAgain} />;
  return (
    <>
      {rows === null ? null : <SideNotice way={way} rows={rows} actions={actions} />}
      {seen.holdings?.dust === 'none' ? <DustNotice way={way} actions={actions} /> : null}
      <TokenNotice row={row} />
    </>
  );
}
