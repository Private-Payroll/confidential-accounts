/** The choice of a token: those the wallet holds, a search, and an id pasted by the person. */
import { Search01Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';
import { Button } from 'vaults-ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from 'vaults-ui/components/dialog';
import { Input } from 'vaults-ui/components/input';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';

import { Coin, Icon, Note, SHEET, VerifiedMark } from '../components/parts.js';
import type { Holdings, Way } from '../wallets/wallet.js';
import { decimalsOf, written } from './amount.js';
import type { Pasted, TokenRow, Tokens } from './tokens-view.js';

export const shortId = (id: string): string => `${id.slice(0, 4)}…${id.slice(-4)}`;

export const letterOf = (row: TokenRow | undefined): string => row?.listed?.symbol.slice(0, 1).toUpperCase() ?? '?';

function Entry({ row, way, onChoose }: { row: TokenRow; way: Way; onChoose: () => void }) {
  const language = useLanguage();
  return (
    <li>
      <Button variant="ghost" className="h-auto w-full justify-start gap-3 px-2 py-2.5 text-start" onClick={onChoose}>
        <Coin letter={letterOf(row)} closed={way === 'back'} />
        <span className="flex min-w-0 flex-1 flex-col whitespace-normal">
          <span className="flex flex-wrap items-center gap-x-2 font-medium">
            {row.listed === null ? null : `${row.listed.symbol}, ${row.listed.name}`}
            <VerifiedMark verified={row.listed?.verified === true} />
          </span>
          <span className="font-mono text-xs text-muted-foreground">{shortId(row.token)}</span>
        </span>
        <span className="min-w-0 text-end wrap-anywhere whitespace-normal tabular-nums">
          {written(row.held, decimalsOf(row), language)}
        </span>
      </Button>
    </li>
  );
}

const matches = (row: TokenRow, text: string): boolean =>
  [row.listed?.symbol, row.listed?.name, row.token].some((of) => of?.toLowerCase().includes(text) === true);

interface Found {
  readonly rows: readonly TokenRow[];
  readonly pasted: Pasted | null;
}

/** An id is looked up as one; anything else narrows the list. */
function foundFor(text: string, holdings: Holdings, way: Way, tokens: Tokens): Found {
  const all = tokens.rows(holdings, way).rows;
  const asked = text.trim().toLowerCase();
  if (asked === '') return { rows: all, pasted: null };
  const pasted = tokens.pasted(asked, holdings, way);
  if (pasted.of === 'row') return { rows: [pasted.row], pasted };
  if (pasted.of === 'not-an-id') return { rows: all.filter((row) => matches(row, asked)), pasted: null };
  return { rows: [], pasted };
}

function Unknown({ row, onUse, onOther }: { row: TokenRow; onUse: () => void; onOther: () => void }) {
  const t = useText();
  const language = useLanguage();
  return (
    <>
      <Note
        tone="warn"
        title={t('picker.unknown.title')}
        action={
          <>
            <Button onClick={onUse}>{t('picker.unknown.use')}</Button>
            <Button variant="ghost" onClick={onOther}>
              {t('picker.unknown.other')}
            </Button>
          </>
        }
      >
        <p>{t('picker.unknown.body')}</p>
        <p className="wrap-anywhere">{t('picker.unknown.held', { held: written(row.held, 0, language) })}</p>
      </Note>
      <p className="font-mono text-xs break-all text-muted-foreground">{row.token}</p>
    </>
  );
}

export interface PickerProps {
  readonly open: boolean;
  readonly way: Way;
  readonly holdings: Holdings;
  readonly tokens: Tokens;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChoose: (row: TokenRow) => void;
}

function Listed({ props, found, onClear }: { props: PickerProps; found: Found; onClear: () => void }) {
  const t = useText();
  const only = found.pasted?.of === 'row' ? found.pasted.row : undefined;
  if (only !== undefined && only.listed === null)
    return <Unknown row={only} onUse={() => props.onChoose(only)} onOther={onClear} />;
  if (found.pasted?.of === 'not-held' || found.pasted?.of === 'not-read')
    return <p className="text-muted-foreground">{t(`picker.${found.pasted.of}`)}</p>;
  if (found.pasted?.of === 'night')
    return (
      <Note title={t('picker.night.title')}>
        <p>{t('picker.night.body')}</p>
      </Note>
    );
  return (
    <>
      {found.rows.length === 0 ? <p className="text-muted-foreground">{t('picker.none-match')}</p> : null}
      <ul className="-mx-2 flex min-h-0 flex-col overflow-y-auto">
        {found.rows.map((row) => (
          <Entry key={row.token} row={row} way={props.way} onChoose={() => props.onChoose(row)} />
        ))}
      </ul>
    </>
  );
}

function Body(props: PickerProps) {
  const t = useText();
  const [text, setText] = useState('');
  const found = foundFor(text, props.holdings, props.way, props.tokens);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('form.token.choose')}</DialogTitle>
        <DialogDescription>{t(`picker.lead.${props.way}`)}</DialogDescription>
      </DialogHeader>
      <div className="relative">
        <span className="absolute start-2.5 top-1/2 -translate-y-1/2 text-muted-foreground">
          <Icon icon={Search01Icon} />
        </span>
        <Input
          className="ps-8"
          aria-label={t('picker.search')}
          placeholder={t('picker.search')}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <Listed props={props} found={found} onClear={() => setText('')} />
      <p className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
        {props.way === 'back' ? t('picker.missing') : props.tokens.verifiedSays}
      </p>
    </>
  );
}

export function Picker(props: PickerProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className={`grid-cols-1 ${SHEET}`}>
        <Body {...props} />
      </DialogContent>
    </Dialog>
  );
}
