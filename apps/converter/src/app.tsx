/** The whole page: the form, what runs, how it ended, and the windows over them. */
import { useState } from 'react';
import { figureOf } from 'vaults-core/core/assets.js';
import { useLanguage, useText } from 'vaults-ui/i18n/provider';
import { closeWalletFrame } from 'vaults-web-shared/wallet-frame.js';

import type { ShownNetwork } from '../network-setting.js';
import type { AskedFor } from './address.js';
import { Lead, Shell } from './components/shell.js';
import { WalletWindow } from './components/wallet-window.js';
import type { Conversions } from './conversion.js';
import { typedAmount } from './screens/amount.js';
import { Chooser } from './screens/chooser.js';
import { End } from './screens/end.js';
import { endWords } from './screens/end-words.js';
import { Form } from './screens/form.js';
import { HowItWorks } from './screens/how-it-works.js';
import { RecordNotice, UnfinishedNotice } from './screens/notices.js';
import { named, startedAt } from './screens/payment-words.js';
import { Picker } from './screens/picker.js';
import { Progress } from './screens/progress.js';
import type { TokenRow, Tokens } from './screens/tokens-view.js';
import { useConversions } from './screens/use-conversions.js';
import { useTokens } from './screens/use-tokens.js';
import { useWallet } from './screens/use-wallet.js';
import { useWallets, type Wallets } from './screens/use-wallets.js';
import { isKept, type Next, type PageWallet, sideOf, type Way } from './wallets/wallet.js';

export interface AppProps {
  readonly conversions: Conversions;
  readonly wallets: Wallets;
  /** Loaded the first time a wallet or a payment needs it. */
  readonly tokens: () => PromiseLike<Tokens>;
  readonly asked: AskedFor;
  readonly network: ShownNetwork;
  readonly walletOrigin: string;
  readonly sourceUrl: string;
}

type Over = 'chooser' | 'picker' | 'how' | null;

function useForm(asked: AskedFor) {
  const [way, setWay] = useState<Way>(asked.way);
  const [token, setToken] = useState(asked.token);
  const [amount, setAmount] = useState('');
  return { way, setWay, token, setToken, amount, setAmount };
}

function usePage({ conversions, wallets, tokens: load, asked }: AppProps) {
  const payments = useConversions(conversions);
  const chosen = useWallet();
  const form = useForm(asked);
  const [over, setOver] = useState<Over>(null);
  const { tokens, failed } = useTokens(
    load,
    over === 'chooser' || chosen.wallet !== null || payments.all.length > 0 || payments.state.now.of !== 'idle'
  );
  const laceWanted = over === 'chooser' || payments.all.some(({ wallet }) => wallet === 'lace');
  const both = useWallets(wallets, laceWanted);
  const { holdings } = chosen.seen;
  /*
   * A private token that is not on the list can be named only by its public id. Known ids are those this browser
   * converted before, and the one chosen now.
   */
  const also = [...payments.state.converted, ...(form.token === null ? [] : [form.token])];
  const rows = holdings === null || tokens === null ? null : tokens.rows(holdings, form.way, also);
  const row = rows?.rows.find(({ token }) => token === form.token);
  const typed = typedAmount(form.amount, row);
  return { tokens, failed, payments, chosen, form, over, setOver, both, rows, row, typed };
}

type Page = ReturnType<typeof usePage>;

/* The picker can name the private tokens this browser converted before, as the form can. */
const withConverted = (tokens: Tokens, converted: readonly string[]): Tokens => ({
  ...tokens,
  rows: (holdings, way) => tokens.rows(holdings, way, converted)
});

/*
 * How much of the same token is held on the other side. Zero where none is held, and null where that side could not be
 * read.
 */
function otherHeld({ chosen, form, row, tokens }: Page): bigint | null {
  const { holdings } = chosen.seen;
  const other: Way = form.way === 'in' ? 'back' : 'in';
  if (holdings === null || tokens === null || row === undefined || sideOf(holdings, other).of !== 'read') return null;
  return tokens.rows(holdings, other, [row.token]).rows.find(({ token }) => token === row.token)?.held ?? 0n;
}

function FormScreen({ page, app, declined }: { page: Page; app: AppProps; declined: string | null }) {
  const { payments, chosen, form, row, rows, typed, setOver } = page;
  const { conversions } = app;
  const turn = (way: Way) => {
    conversions.done();
    form.setWay(way);
    form.setAmount('');
  };
  const start = () => {
    if (chosen.wallet === null || row === undefined || typed.of !== 'amount') return;
    conversions.done();
    void conversions.start(chosen.wallet, { way: form.way, token: row.token, amount: typed.units });
  };
  return (
    <Form
      facts={{ way: form.way, seen: chosen.seen, rows, row, typed, closed: payments.closed }}
      wallet={chosen.wallet?.name ?? null}
      amount={form.amount}
      otherHeld={otherHeld(page)}
      declined={declined}
      onAmount={(amount) => {
        conversions.done();
        form.setAmount(amount);
      }}
      onPick={() => setOver(chosen.wallet === null || chosen.seen.holdings === null ? 'chooser' : 'picker')}
      onWay={turn}
      onChoose={() => setOver('chooser')}
      onRead={chosen.read}
      onStart={start}
      actions={{
        network: app.network.label,
        onTryAgain: chosen.read,
        onOpenWallet:
          chosen.wallet?.name === 'ours' ? () => window.open(app.walletOrigin, '_blank', 'noreferrer') : null,
        onTurnIn: () => turn('in'),
        onPick: () => setOver('picker')
      }}
    />
  );
}

function Ended({ page, app }: { page: Page; app: AppProps }) {
  const t = useText();
  const language = useLanguage();
  const { now } = page.payments.state;
  const { chosen, form, both, tokens } = page;
  if (now.of !== 'ended' || tokens === null) return null;
  const { what, end } = now;
  const words = named(what, tokens, language, t);
  const name = isKept(what) ? what.wallet : (chosen.wallet?.name ?? 'ours');
  const which = t(`what.${what.way}`, { ...words });
  const lead = isKept(what) ? t('note.started', { what: which, when: startedAt(what.startedAt, language, t) }) : which;
  const leave = (way: Way, amount: string) => {
    if (isKept(what)) page.payments.seen(what.id);
    app.conversions.done();
    form.setWay(way);
    form.setAmount(amount);
  };
  const back = (way: Way, amount = '') => {
    leave(way, amount);
    if (end.state === 'not-sent') return;
    chosen.outdate();
    /* Lace has already let this page in, so its balances can be read again without asking the person. */
    if (name === 'lace') chosen.read();
  };
  const again = () => {
    form.setToken(what.token);
    back(what.way, figureOf(what.amount, tokens.listed(what.token)?.decimals ?? 0));
  };
  /*
   * The balance is shown on the form. It is read by the wallet that made the payment, at once from this press, as a
   * browser requires.
   */
  const read = () => {
    leave(what.way, '');
    const wallet = both.named(name);
    if (wallet === null) return page.setOver('chooser');
    chosen.connect(wallet);
  };
  const press = (next: Next) => {
    const wallet = both.named(name);
    if (next === 'new') return again();
    if (wallet !== null && isKept(what)) void app.conversions.next(wallet, what, next);
  };
  const nameless = tokens.listed(what.token) === null;
  return (
    <End
      end={end}
      way={what.way}
      words={endWords({ end, way: what.way, wallet: name, words, which: lead, nameless }, t)}
      onNext={press}
      onDone={() => back(what.way)}
      onTurnBack={() => back('back')}
      onRead={read}
    />
  );
}

function Main({ page, app }: { page: Page; app: AppProps }) {
  const { payments, chosen, both, setOver, tokens } = page;
  const language = useLanguage();
  const t = useText();
  const { now, unfinished } = payments.state;
  const stop = app.conversions.stopWaiting;
  if (now.of === 'running') {
    if (tokens === null) return null;
    const name = chosen.wallet?.name ?? 'ours';
    return (
      <Progress
        what={now.what}
        step={now.step}
        wallet={isKept(now.what) ? now.what.wallet : name}
        tokens={tokens}
        onStop={stop}
      />
    );
  }
  const declined = now.of === 'ended' && now.end.state === 'not-sent' && now.end.why === 'declined';
  if (now.of === 'ended' && !declined) return <Ended page={page} app={app} />;
  /* Names the token the person refused, because the form may now hold another one. */
  let refused: string | null = null;
  if (declined && tokens !== null) {
    const key = tokens.listed(now.what.token) === null ? 'end.declined.body.nameless' : 'end.declined.body';
    refused = t(key, { ...named(now.what, tokens, language, t) });
  }
  return (
    <>
      {chosen.wallet === null && unfinished.of === 'read' && payments.all.length === 0 ? <Lead /> : null}
      {/* Without the code that names tokens, no kept payment can be shown or checked, so the person is told that the record could not be read. */}
      <RecordNotice unfinished={page.failed ? { of: 'not-read' } : unfinished} />
      {(tokens === null ? [] : payments.all).map((conversion) => (
        <UnfinishedNotice
          key={conversion.id}
          conversion={conversion}
          tokens={tokens!}
          onCheck={(one) => {
            const wallet = both.named(one.wallet);
            if (wallet === null) return setOver('chooser');
            payments.check(wallet, one);
          }}
        />
      ))}
      <FormScreen page={page} app={app} declined={refused} />
    </>
  );
}

export function App(app: AppProps) {
  const page = usePage(app);
  const { chosen, form, over, setOver, both, payments } = page;
  const { holdings } = chosen.seen;
  const close = () => setOver(null);
  const choose = (wallet: PageWallet | null) => {
    if (wallet === null) return;
    close();
    chosen.connect(wallet);
  };
  const lace = chosen.laceCannot ? 'cannot' : both.presence;
  return (
    <>
      <Shell
        wallet={chosen.wallet?.name ?? null}
        network={app.network}
        sourceUrl={app.sourceUrl}
        onWallet={() => setOver('chooser')}
        onHow={() => setOver('how')}
      >
        <Main page={page} app={app} />
      </Shell>
      <Chooser
        open={over === 'chooser'}
        lace={lace}
        laceReady={both.lace !== null}
        onOpenChange={close}
        onOurs={() => choose(both.ours)}
        onLace={() => choose(both.lace)}
      />
      {holdings === null || page.tokens === null ? null : (
        <Picker
          open={over === 'picker'}
          way={form.way}
          holdings={holdings}
          tokens={withConverted(page.tokens, payments.state.converted)}
          onOpenChange={close}
          onChoose={(picked: TokenRow) => {
            /* Choosing another token takes away the note about the one that was refused. */
            if (payments.state.now.of === 'ended') app.conversions.done();
            form.setToken(picked.token);
            close();
          }}
        />
      )}
      <HowItWorks open={over === 'how'} onOpenChange={close} />
      <WalletWindow
        onClose={() => {
          if (payments.state.now.of === 'running') app.conversions.stopWaiting();
          closeWalletFrame();
        }}
      />
    </>
  );
}
