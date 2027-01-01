/** What is put in and what is got: the token, the amount typed, what is held, and the same amount on the other side. */
import { ArrowDown01Icon, ArrowDown02Icon } from '@hugeicons/core-free-icons';
import { Button } from 'vaults-ui/components/button';
import { Input } from 'vaults-ui/components/input';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';

import { Coin, Icon, Side, VerifiedMark } from '../components/parts.js';
import type { WalletName, Way } from '../wallets/wallet.js';
import { allOf, decimalsOf, type Typed, written } from './amount.js';
import { letterOf, shortId } from './picker.js';
import type { TokenRow } from './tokens-view.js';

export interface CardsProps {
  readonly way: Way;
  readonly row: TokenRow | undefined;
  readonly amount: string;
  readonly typed: Typed;
  /** What the other side held before, where the wallet read it. */
  readonly otherHeld: bigint | null;
  /** True where nothing may be chosen or typed. */
  readonly closed: boolean;
  readonly onAmount: (amount: string) => void;
  readonly onPick: () => void;
  /** Null before a wallet is chosen. */
  readonly wallet: WalletName | null;
}

const symbolOf = (row: TokenRow | undefined, units: string): string =>
  row?.listed?.symbol ?? (row === undefined ? '' : units);

function TokenButton({ way, row, closed, onPick }: CardsProps) {
  const t = useText();
  if (row === undefined)
    return (
      <Button variant="outline" size="lg" className="shrink-0" disabled={closed} onClick={onPick}>
        {t('form.token.choose')}
        <Icon icon={ArrowDown01Icon} className="size-3.5" />
      </Button>
    );
  return (
    <Button
      variant="outline"
      size="lg"
      className="h-10 shrink-0 ps-1.5"
      aria-label={t('form.token.change', { symbol: row.listed?.symbol ?? shortId(row.token) })}
      disabled={closed}
      onClick={onPick}
    >
      <Coin letter={letterOf(row)} closed={way === 'back'} size="size-7" />
      {row.listed === null ? <span className="font-mono text-xs">{shortId(row.token)}</span> : row.listed.symbol}
      <Icon icon={ArrowDown01Icon} className="size-3.5" />
    </Button>
  );
}

function badKey({ typed, row }: CardsProps): string | null {
  /* How many decimals a token has is not known until the wallet has been read. */
  if (row === undefined) return null;
  if (typed.of === 'bad') return `form.bad.${typed.why}`;
  if (typed.of === 'amount' && typed.units > row.held) return 'form.bad.too-much';
  return null;
}

function Held(props: CardsProps) {
  const t = useText();
  const language = useLanguage();
  const { row } = props;
  if (row === undefined) return null;
  const held = written(row.held, decimalsOf(row), language);
  return (
    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 wrap-anywhere">
        {t('form.hold', { held, symbol: symbolOf(row, t('form.token.units')) })}
        <VerifiedMark verified={row.listed?.verified === true} />
      </span>
      <Button
        variant="ghost"
        className="-me-2 h-11 shrink-0 px-3"
        disabled={props.closed}
        onClick={() => props.onAmount(allOf(row))}
      >
        {t('form.max')}
      </Button>
    </div>
  );
}

function PutIn(props: CardsProps) {
  const t = useText();
  const bad = badKey(props);
  const symbol = props.row?.listed?.symbol ?? '';
  return (
    <div className={`flex min-w-0 flex-col gap-2 rounded-xl border p-3.5 ${bad === null ? '' : 'border-destructive'}`}>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span>{t('form.put-in')}</span>
        <Side of={props.way === 'back' ? 'private' : 'public'} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Input
          className="-mx-2 h-11 min-w-0 flex-1 border-0 px-2 text-3xl font-semibold tracking-tight tabular-nums md:text-3xl dark:bg-transparent"
          aria-label={t('form.amount')}
          aria-invalid={bad !== null}
          inputMode="decimal"
          autoComplete="off"
          placeholder={t('form.amount.empty')}
          value={props.amount}
          disabled={props.closed}
          onChange={(e) => props.onAmount(e.target.value)}
        />
        <TokenButton {...props} />
      </div>
      {bad === null ? null : (
        <p className="text-sm text-destructive" role="alert">
          {t(bad, { symbol, count: decimalsOf(props.row) })}
        </p>
      )}
      <Held {...props} />
    </div>
  );
}

function Get(props: CardsProps) {
  const t = useText();
  const language = useLanguage();
  const { way, row, typed, otherHeld } = props;
  const units = typed.of === 'amount' ? typed.units : null;
  const fine = units !== null && row !== undefined && units <= row.held;
  const shown = units === null ? t('form.amount.empty') : written(units, decimalsOf(row), language);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border bg-muted/40 p-3.5">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <span>{t('form.get')}</span>
        <Side of={way === 'back' ? 'public' : 'private'} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span
          className={`min-w-0 text-3xl font-semibold tracking-tight wrap-anywhere tabular-nums ${units === null ? 'text-muted-foreground' : ''}`}
        >
          {shown}
        </span>
        {row === undefined ? null : (
          <span className="flex shrink-0 items-center gap-2 pe-2 text-sm font-medium">
            <Coin letter={letterOf(row)} closed={way === 'in'} size="size-7" />
            {row.listed?.symbol}
          </span>
        )}
      </div>
      {fine && otherHeld !== null ? (
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {t(props.wallet === 'ours' ? `form.balance-after.${way}.ours` : `form.balance-after.${way}`, {
            amount: written(otherHeld + units, decimalsOf(row), language),
            symbol: symbolOf(row, t('form.token.units'))
          })}
        </p>
      ) : null}
    </div>
  );
}

export function AmountCards(props: CardsProps) {
  return (
    <div className="relative flex min-w-0 flex-col gap-1.5">
      <PutIn {...props} />
      <div className="z-10 -my-4 flex justify-center">
        <span className="flex size-9 items-center justify-center rounded-full border bg-background">
          <Icon icon={ArrowDown02Icon} />
        </span>
      </div>
      <Get {...props} />
    </div>
  );
}
