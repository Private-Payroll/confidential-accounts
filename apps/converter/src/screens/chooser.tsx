/** The choice of a wallet: ours, and Lace where this build offers it. */
import { ArrowUpRight01Icon, Wallet01Icon } from '@hugeicons/core-free-icons';
import type { ReactNode } from 'react';
import { Button } from 'vaults-ui/components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from 'vaults-ui/components/dialog';
import { useText } from 'vaults-ui/i18n/provider';

import { Icon, SHEET } from '../components/parts.js';
import type { LacePresence } from '../wallets/lace-here.js';

const LACE_HOME = 'https://www.lace.io';

const Row = ({ title, lead, side, dim }: { title: string; lead: string; side: ReactNode; dim?: boolean }) => (
  <div className={`flex items-center gap-3 rounded-xl border p-3 ${dim === true ? 'bg-muted/40' : ''}`}>
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border">
      <Icon icon={Wallet01Icon} className="size-5" />
    </span>
    <div className="min-w-0 flex-1">
      <h3 className="font-medium">{title}</h3>
      <p className="text-muted-foreground">{lead}</p>
    </div>
    <div className="shrink-0">{side}</div>
  </div>
);

function LaceRow({ presence, ready, onConnect }: { presence: LacePresence; ready: boolean; onConnect: () => void }) {
  const t = useText();
  if (presence === 'not-offered') return null;
  return (
    <Row
      title={t('app.wallet.lace')}
      dim={presence !== 'here'}
      lead={t(presence === 'here' ? 'chooser.lace.found' : `chooser.lace.${presence}`)}
      side={
        presence === 'absent' ? (
          <Button variant="outline" asChild>
            <a data-touch href={LACE_HOME} target="_blank" rel="noreferrer">
              {t('chooser.lace.get')}
              <Icon icon={ArrowUpRight01Icon} className="size-3.5" />
            </a>
          </Button>
        ) : (
          <Button
            variant="outline"
            aria-label={t('chooser.lace.connect.named')}
            disabled={presence === 'cannot' || !ready}
            onClick={onConnect}
          >
            {t('chooser.lace.connect')}
          </Button>
        )
      }
    />
  );
}

export function Chooser(props: {
  open: boolean;
  lace: LacePresence;
  /** Whether Lace's code is loaded, so that a press reaches it at once. */
  laceReady: boolean;
  onOpenChange: (open: boolean) => void;
  onOurs: () => void;
  onLace: () => void;
}) {
  const t = useText();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className={SHEET}>
        <DialogHeader>
          <DialogTitle>{t('app.wallet.choose')}</DialogTitle>
          <DialogDescription>{t('chooser.lead')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Row
            title={t('app.wallet.ours')}
            lead={t('chooser.ours.body')}
            side={
              <Button aria-label={t('chooser.ours.open.named')} onClick={props.onOurs}>
                {t('chooser.ours.open')}
              </Button>
            }
          />
          <LaceRow presence={props.lace} ready={props.laceReady} onConnect={props.onLace} />
        </div>
        <p className="text-xs text-muted-foreground">
          {t(props.lace === 'absent' ? 'chooser.foot.reload' : 'chooser.foot')}
        </p>
      </DialogContent>
    </Dialog>
  );
}
