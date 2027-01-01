/** What a payment does before it is pressed: where it goes, the rate, the fee and who can see it. */
import { useText } from 'vaults-ui/i18n/provider';

import { Line, Note } from '../components/parts.js';
import type { WalletName, Way } from '../wallets/wallet.js';

export function Summary({ way, wallet }: { way: Way; wallet: WalletName }) {
  const t = useText();
  return (
    <>
      <dl className="flex flex-col gap-1.5 text-sm">
        <Line name={t('form.goes-to')}>{t(`form.goes-to.${wallet}`)}</Line>
        <Line name={t('form.rate')}>{t('form.rate.value')}</Line>
        <Line name={t('form.fee')}>{t(`form.fee.${way}`)}</Line>
        <Line name={t('form.seen')}>{t('form.seen.value')}</Line>
      </dl>
      {way === 'back' ? <p className="text-sm text-muted-foreground">{t('form.matched')}</p> : null}
      {wallet === 'lace' ? (
        <Note tone="warn" title={t('form.lace-warn.title')}>
          <p>{t('form.lace-warn.body')}</p>
        </Note>
      ) : null}
    </>
  );
}
