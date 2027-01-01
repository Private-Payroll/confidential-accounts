/** What this page does, what stays private, what everyone can see, the wallets and the fee. */
import { Dialog, DialogContent, DialogHeader, DialogTitle } from 'vaults-ui/components/dialog';
import { useText } from 'vaults-ui/i18n/provider';

import { SHEET } from '../components/parts.js';

const PARTS = ['what', 'private', 'seen', 'wallets', 'fee', 'browser'] as const;

export function HowItWorks({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useText();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={SHEET} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('app.footer.how')}</DialogTitle>
        </DialogHeader>
        {PARTS.map((part) => (
          <div key={part} className="flex flex-col gap-1">
            <h3 className="font-medium">{t(`how.${part}.title`)}</h3>
            <p className="text-muted-foreground">{t(`how.${part}.body`)}</p>
          </div>
        ))}
      </DialogContent>
    </Dialog>
  );
}
