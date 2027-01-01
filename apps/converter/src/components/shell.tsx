/** The page around the form: the mark and the name, light or dark, the wallet, and the three links at the foot. */
import { ArrowDown01Icon, Moon02Icon, Sun03Icon, Wallet01Icon } from '@hugeicons/core-free-icons';
import { type ReactNode, useState } from 'react';
import { Badge } from 'vaults-ui/components/badge';
import { Button } from 'vaults-ui/components/button';
import { useText } from 'vaults-ui/i18n/provider';

import type { ShownNetwork } from '../../network-setting.js';
import type { WalletName } from '../wallets/wallet.js';
import { Icon, Mark } from './parts.js';

/* As the computer is when the page opens; a press changes it for this visit. */
function ThemeButton() {
  const t = useText();
  const [dark, setDark] = useState(() => document.documentElement.dataset['theme'] === 'dark');
  const turn = () => {
    if (dark) delete document.documentElement.dataset['theme'];
    else document.documentElement.dataset['theme'] = 'dark';
    setDark(!dark);
  };
  return (
    <Button variant="ghost" size="icon" aria-label={t('app.theme')} onClick={turn}>
      <Icon icon={dark ? Sun03Icon : Moon02Icon} />
    </Button>
  );
}

export interface ShellProps {
  readonly wallet: WalletName | null;
  readonly network: ShownNetwork;
  readonly sourceUrl: string;
  readonly onWallet: () => void;
  readonly onHow: () => void;
  readonly children: ReactNode;
}

export function Shell({ wallet, network, sourceUrl, onWallet, onHow, children }: ShellProps) {
  const t = useText();
  const link = 'underline underline-offset-4';
  return (
    <div className="flex min-h-svh flex-col bg-sidebar text-foreground">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 px-3 md:px-6">
        <span className="flex items-center gap-2 font-semibold tracking-tight whitespace-nowrap">
          <Mark />
          {t('app.name')}
        </span>
        {network.test ? (
          <Badge variant="secondary" className="hidden sm:inline-flex">
            {t('app.test-network', { network: network.label })}
          </Badge>
        ) : null}
        <div className="ms-auto flex items-center gap-1.5">
          <ThemeButton />
          <Button
            variant="outline"
            aria-label={wallet === 'ours' ? t('app.wallet.ours') : undefined}
            onClick={onWallet}
          >
            <Icon icon={Wallet01Icon} />
            {wallet === null ? (
              <>
                <span className="sm:hidden">{t('app.wallet.short')}</span>
                <span className="hidden sm:inline">{t('app.wallet.choose')}</span>
              </>
            ) : wallet === 'ours' ? (
              <>
                <span className="sm:hidden">{t('app.wallet.ours.short')}</span>
                <span className="hidden sm:inline">{t('app.wallet.ours')}</span>
              </>
            ) : (
              t('app.wallet.lace')
            )}
            <Icon icon={ArrowDown01Icon} className="size-3.5" />
          </Button>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-[33rem] min-w-0 flex-1 flex-col gap-4 px-3 pt-3 pb-10 md:pt-10">
        {children}
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 px-4 pb-6 text-xs text-muted-foreground">
        {network.test ? <span className="sm:hidden">{t('app.test-network', { network: network.label })}</span> : null}
        <Button variant="link" className="px-0 text-xs text-muted-foreground underline" onClick={onHow}>
          {t('app.footer.how')}
        </Button>
        {network.listPath === null ? null : (
          <a data-touch className={link} href={network.listPath}>
            {t('app.footer.list')}
          </a>
        )}
        <a data-touch className={link} href={sourceUrl} target="_blank" rel="noreferrer">
          {t('app.footer.source')}
        </a>
      </footer>
    </div>
  );
}

export function Lead() {
  const t = useText();
  return (
    <div className="flex flex-col gap-1.5 px-1 pb-1">
      <h1 className="font-heading text-2xl font-semibold tracking-tight text-balance">{t('lead.title')}</h1>
      <p className="text-muted-foreground">{t('lead.body')}</p>
    </div>
  );
}
