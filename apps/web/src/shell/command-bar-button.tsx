import { Search01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Button, Kbd, useText } from 'vaults-ui';

import { SHORTCUT } from '../shortcuts.js';
import { ShortcutKeys } from './shortcut-keys.js';

/** The command bar's button, at the top of every page: the way in for a person who does not use the shortcut, or whose browser keeps it. */
export function CommandBarButton({ onOpen }: { onOpen: () => void }) {
  const t = useText();
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={onOpen}
      className="gap-2 text-muted-foreground"
      data-action="open-command-bar"
    >
      <HugeiconsIcon icon={Search01Icon} strokeWidth={2} />
      <span>{t('commandBar.button')}</span>
      <Kbd>
        <ShortcutKeys id={SHORTCUT.commandBar} bare />
      </Kbd>
    </Button>
  );
}
