import {
  KeyboardIcon,
  LanguageSquareIcon,
  Logout01Icon,
  Settings01Icon,
  UnfoldMoreIcon,
  UserSwitchIcon,
  Wallet01Icon
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { lazy, Suspense } from 'react';
import {
  Avatar,
  AvatarFallback,
  ComingSoon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  SectionLoading,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  usePopupSide,
  useSidebar,
  useText
} from 'vaults-ui';

import { languageName, LANGUAGES } from '../languages.js';
import { SETTINGS_OF, VIEWS } from '../pages.js';
import { FOLLOW_BROWSER, MODE_NAMES, MODES } from '../preferences.js';
import { go } from '../router.js';
import { useSession } from '../session.js';
import { SHORTCUT } from '../shortcuts.js';
import { useLeaving, usePanel } from './right-panel.js';
import { ShortcutKeys } from './shortcut-keys.js';

/** The account's tokens are fetched when Balances is pressed, so they are not part of what every page loads first. */
const AccountTokens = lazy(() => import('../actions/account-tokens.js').then((m) => ({ default: m.AccountTokens })));

/** The first letter of a name, for the avatar when there is no picture. */
const initial = (name: string): string => Array.from(name.trim())[0]?.toUpperCase() ?? '';

/** Light, dark or as the computer is. */
function ModeChoice() {
  const t = useText();
  const { preferences, choose } = useSession();
  return (
    <DropdownMenuRadioGroup
      value={preferences.mode}
      onValueChange={(named) => {
        const mode = MODES.find((m) => m === named);
        if (mode !== undefined) choose({ mode });
      }}
    >
      {MODES.map((m) => (
        <DropdownMenuRadioItem key={m} value={m} data-mode={m}>
          {MODE_NAMES[m](t)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function LanguageChoice() {
  const t = useText();
  const { preferences, choose } = useSession();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-action="language">
        <HugeiconsIcon icon={LanguageSquareIcon} strokeWidth={2} />
        {t('language.title')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={preferences.language ?? FOLLOW_BROWSER}
          onValueChange={(v) => choose({ language: v === FOLLOW_BROWSER ? null : v })}
        >
          <DropdownMenuRadioItem value={FOLLOW_BROWSER}>{t('language.followBrowser')}</DropdownMenuRadioItem>
          {LANGUAGES.map((l) => (
            <DropdownMenuRadioItem key={l.tag} value={l.tag} lang={l.tag} data-language={l.tag}>
              {languageName(l.tag)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The account menu at the foot of the menu. The account's addresses are shown Coming soon, and its balances only once the
 * person's wallet is asked for them in the panel. */
export function AccountMenu({ showShortcuts }: { showShortcuts: () => void }) {
  const t = useText();
  const { person, viewer, chooseView, signOut } = useSession();
  const { isMobile, setOpenMobile } = useSidebar();
  const { end } = usePopupSide();
  const panel = usePanel();
  const leaving = useLeaving();
  const other = viewer.view === VIEWS.company ? VIEWS.employee : VIEWS.company;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              data-action="account-menu"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg">{initial(person.name)}</AvatarFallback>
              </Avatar>
              <span className="grid flex-1 text-start text-sm leading-tight">
                <span className="truncate font-medium">{person.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {viewer.view === VIEWS.company ? t('view.company') : t('view.employee')}
                </span>
              </span>
              <HugeiconsIcon icon={UnfoldMoreIcon} strokeWidth={2} className="ms-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-64 rounded-lg"
            side={isMobile ? 'bottom' : end}
            align="end"
            sideOffset={4}
            data-account-menu
          >
            <DropdownMenuLabel className="font-normal">
              <span className="block truncate text-sm font-medium">{person.name}</span>
              <span className="block text-xs text-muted-foreground">{t('account.signedIn')}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <div className="flex flex-col gap-1.5 px-2 py-1.5 text-sm" data-account-details>
              {[t('account.privateAddress'), t('account.publicAddress')].map((name) => (
                <div key={name} className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">{name}</span>
                  <ComingSoon explanation={t('account.detailsSoon')} />
                </div>
              ))}
              <DropdownMenuItem
                onSelect={() => {
                  setOpenMobile(false);
                  panel.open({
                    title: t('account.balances'),
                    body: (
                      <Suspense fallback={<SectionLoading box={false} rows={1} />}>
                        <AccountTokens />
                      </Suspense>
                    )
                  });
                }}
                data-action="account-balances"
              >
                <HugeiconsIcon icon={Wallet01Icon} strokeWidth={2} />
                {t('account.balances')}
              </DropdownMenuItem>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('appearance.mode.title')}
            </DropdownMenuLabel>
            <ModeChoice />
            <LanguageChoice />
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {viewer.signs ? (
                <DropdownMenuItem onSelect={leaving(() => chooseView(other))} data-action="switch-view">
                  <HugeiconsIcon icon={UserSwitchIcon} strokeWidth={2} />
                  {other === VIEWS.employee ? t('view.toEmployee') : t('view.toCompany')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={leaving(() => go(SETTINGS_OF[viewer.view]))}>
                <HugeiconsIcon icon={Settings01Icon} strokeWidth={2} />
                {t('page.settings.name')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={showShortcuts}>
                <HugeiconsIcon icon={KeyboardIcon} strokeWidth={2} />
                {t('shortcuts.title')}
                <DropdownMenuShortcut>
                  <ShortcutKeys id={SHORTCUT.everyShortcut} bare />
                </DropdownMenuShortcut>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut} data-action="sign-out">
              <HugeiconsIcon icon={Logout01Icon} strokeWidth={2} />
              {t('account.signOut')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
