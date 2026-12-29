import { type ComponentType, Fragment, type ReactNode, useEffect, useState } from 'react';
import {
  PageLayout,
  Separator,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
  useText
} from 'vaults-ui';

import { EVERY_PAGE, type Page, type PageId, PAGES, pagesByShortcut } from '../pages.js';
import { computerIsDark, MODES, themeFor } from '../preferences.js';
import { CompanyRecordsProvider } from '../records/company-records.js';
import { go } from '../router.js';
import { useSession } from '../session.js';
import { useShortcuts } from '../shortcuts.js';
import { AccountMenu } from './account-menu.js';
import { CommandBarButton } from './command-bar-button.js';
import { CompanySwitcher } from './company-switcher.js';
import { Menu } from './menu.js';
import { PanelProvider, RightPanel, useLeaving, usePanel } from './right-panel.js';
import { ViewBanner } from './view-banner.js';

/** The frame every page of a signed-in person sits in: the menu, the page, and the panel over it. The company's records are read
 * once here; the panel, the page and every form in them belong to one person, company and view, and start afresh with another. */
export function Shell({ current, children }: { current: PageId | null; children?: ReactNode }) {
  const { person, company, viewer } = useSession();
  return (
    <SidebarProvider>
      <CompanyRecordsProvider>
        <Fragment key={person.id}>
          <Fragment key={company}>
            <PanelProvider key={viewer.view}>
              <Frame current={current}>{children}</Frame>
            </PanelProvider>
          </Fragment>
        </Fragment>
      </CompanyRecordsProvider>
    </SidebarProvider>
  );
}

const commandBarPart = () => import('./command-bar.js').then((part) => part.CommandBar);
const shortcutsHelpPart = () => import('./shortcuts-help.js').then((part) => part.ShortcutsHelp);

interface Opened {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** A part of the frame loaded the first time it is opened; one that did not arrive is closed again, so the next press asks for it anew. */
function OnceOpened<Props extends Opened>({
  load,
  props
}: {
  load: () => Promise<ComponentType<Props>>;
  props: Props;
}) {
  const { open, onOpenChange } = props;
  const [part, setPart] = useState<{ readonly Shown: ComponentType<Props> } | null>(null);
  useEffect(() => {
    if (!open || part !== null) return undefined;
    let alive = true;
    load().then(
      (Shown) => {
        if (alive) setPart({ Shown });
      },
      () => {
        if (alive) onOpenChange(false);
      }
    );
    return () => {
      alive = false;
    };
  }, [open, onOpenChange, load, part]);
  return part === null ? null : <part.Shown {...props} />;
}

function Frame({ current, children }: { current: PageId | null; children?: ReactNode }) {
  const words = useText();
  const session = useSession();
  const { toggleSidebar } = useSidebar();
  const panel = usePanel();
  const [commandBar, setCommandBar] = useState(false);
  const [help, setHelp] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const leaving = useLeaving();
  const { viewer, preferences, choose } = session;
  const shownDark = themeFor(preferences.mode, computerIsDark()) === MODES[1];

  const toPages = Object.fromEntries(
    Object.entries(pagesByShortcut(EVERY_PAGE, viewer)).flatMap(([s, id]) =>
      id === undefined ? [] : [[s, leaving(() => go(id))]]
    )
  );
  useShortcuts(
    {
      ...toPages,
      commandBar: () => setCommandBar(true),
      everyShortcut: () => setHelp(true),
      toggleMenu: toggleSidebar,
      switchCompany: leaving(() => setSwitcher(true)),
      lightOrDark: () => choose({ mode: shownDark ? MODES[0] : MODES[1] }),
      close: panel.shown === null ? undefined : panel.dismiss
    },
    session.mac
  );

  const page = current === null ? null : (PAGES[current] as Page);
  return (
    <>
      <Sidebar collapsible="icon" variant="inset" data-menu>
        <SidebarHeader>
          <CompanySwitcher open={switcher} onOpenChange={setSwitcher} />
        </SidebarHeader>
        <SidebarContent>
          <Menu current={current} />
        </SidebarContent>
        <SidebarFooter>
          <AccountMenu showShortcuts={() => setHelp(true)} />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <SidebarTrigger />
          <Separator orientation="vertical" className="me-1 data-vertical:h-4 data-vertical:self-center" />
          <span className="truncate text-sm font-medium" data-page-name>
            {page === null ? null : page.name(words)}
          </span>
          <div className="ms-auto">
            <CommandBarButton onOpen={() => setCommandBar(true)} />
          </div>
        </header>
        <ViewBanner />
        <div className="flex-1" data-page-body>
          <PageLayout>{children}</PageLayout>
        </div>
      </SidebarInset>
      <RightPanel />
      <OnceOpened
        load={commandBarPart}
        props={{
          open: commandBar,
          onOpenChange: setCommandBar,
          openSwitcher: () => setSwitcher(true),
          openHelp: () => setHelp(true)
        }}
      />
      <OnceOpened load={shortcutsHelpPart} props={{ open: help, onOpenChange: setHelp }} />
    </>
  );
}
