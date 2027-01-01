/** The one form: which way, what goes in, what comes out, and the one press. */
import { Button } from 'vaults-ui/components/button';
import { Tabs, TabsList, TabsTrigger } from 'vaults-ui/components/tabs';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';

import { Note, Panel } from '../components/parts.js';
import type { WalletName, Way } from '../wallets/wallet.js';
import { decimalsOf, written } from './amount.js';
import { AmountCards, type CardsProps } from './amount-cards.js';
import { type FormFacts, reasonOf } from './form-state.js';
import { FormNotices, type NoticeActions } from './notices.js';
import { Summary } from './summary.js';

export interface FormProps extends Omit<CardsProps, 'way' | 'row' | 'typed' | 'closed'> {
  readonly facts: FormFacts;
  /** Null before a wallet is chosen. */
  readonly wallet: WalletName | null;
  readonly actions: NoticeActions;
  /** What is said of a payment refused in the wallet, until something is changed. */
  readonly declined: string | null;
  readonly onWay: (way: Way) => void;
  readonly onChoose: () => void;
  readonly onRead: () => void;
  readonly onStart: () => void;
}

interface Press {
  readonly label: string;
  readonly onClick: () => void;
  readonly off: boolean;
  readonly under: string | null;
}

function usePress({ facts, wallet, declined, onChoose, onRead, onStart }: FormProps): Press {
  const t = useText();
  const language = useLanguage();
  const { way, seen, row, typed, closed } = facts;
  const why = reasonOf(facts);
  const reason =
    why === null ? null : t(why, { held: row === undefined ? '' : written(row.held, decimalsOf(row), language) });
  if (wallet === null)
    return {
      label: t('app.wallet.choose'),
      onClick: onChoose,
      off: closed !== null,
      under: reason ?? t('form.reason.wallet-hint')
    };
  if (seen.stale && closed === null) return { label: t('form.read-again'), onClick: onRead, off: false, under: null };
  return {
    label: declined !== null ? t('end.next.new') : t(`form.tab.${way}`),
    onClick: onStart,
    off: why !== null || closed !== null || seen.holdings === null || typed.of !== 'amount',
    under: reason
  };
}

export function Form(props: FormProps) {
  const t = useText();
  const { facts, wallet, actions, declined } = props;
  const { way, row, typed, closed } = facts;
  const press = usePress(props);
  const settled = closed === null && typed.of === 'amount' && row !== undefined && typed.units <= row.held;
  return (
    <Panel>
      <Tabs value={way} onValueChange={(next) => props.onWay(next === 'back' ? 'back' : 'in')}>
        <TabsList className="w-full">
          <TabsTrigger value="in" className="flex-1 justify-center">
            {t('form.tab.in')}
          </TabsTrigger>
          <TabsTrigger value="back" className="flex-1 justify-center">
            {t('form.tab.back')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {declined !== null ? (
        <Note title={t('end.declined.title')}>
          <p>{declined}</p>
        </Note>
      ) : null}
      <FormNotices facts={facts} actions={actions} />
      <AmountCards {...props} way={way} row={row} typed={typed} closed={closed !== null} />
      {settled && wallet !== null ? <Summary way={way} wallet={wallet} /> : null}
      <div className="flex flex-col gap-2">
        <Button size="lg" className="h-11 w-full text-base" disabled={press.off} onClick={press.onClick}>
          {press.label}
        </Button>
        {press.under === null ? null : <p className="text-center text-sm text-muted-foreground">{press.under}</p>}
      </div>
    </Panel>
  );
}
