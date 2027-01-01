import { UserAccountIcon } from '@hugeicons/core-free-icons';
import { useCallback, useEffect, useState } from 'react';
import { Alert, AlertDescription, Badge, Button, EmptyState, Section, SectionRow, useText } from 'vaults-ui';

import { ENDING, type Ending, endOtherSignIns, endSignIn, readSignIns, type SignIn } from '../adapters/sign-ins.js';
import { useMoment } from '../records/parts.js';
import { useCurrentPage } from '../router.js';
import { useSession } from '../session.js';

type Name = (t: ReturnType<typeof useText>) => string;

/* Each shape runs to the end of the string: a browser built on another adds its own name there, and matches none. */
const BROWSERS: readonly (readonly [RegExp, Name])[] = [
  [/\) Chrome\/[\d.]+ (Mobile )?Safari\/537\.36$/, (t) => t('accountAndDevices.chrome')],
  [/\) Chrome\/[\d.]+ (Mobile )?Safari\/537\.36 EdgA?\/[\d.]+$/, (t) => t('accountAndDevices.edge')],
  [/\) EdgiOS\/[\d.]+ (Version\/[\d.]+ )?Mobile\/\w+ Safari\/[\d.]+$/, (t) => t('accountAndDevices.edge')],
  [/\) Chrome\/[\d.]+ (Mobile )?Safari\/537\.36 Brave\/[\d.]+$/, (t) => t('accountAndDevices.brave')],
  [/\) CriOS\/[\d.]+ Mobile\/\w+ Safari\/[\d.]+$/, (t) => t('accountAndDevices.chrome')],
  [/\) Gecko\/[\d.]+ Firefox\/[\d.]+$/, (t) => t('accountAndDevices.firefox')],
  [/\) FxiOS\/[\d.]+ Mobile\/\w+ Safari\/[\d.]+$/, (t) => t('accountAndDevices.firefox')],
  [
    /^Mozilla\/5\.0 \((Macintosh|iPhone|iPad);.*\) Version\/[\d.]+ (Mobile\/\w+ )?Safari\/[\d.]+$/,
    (t) => t('accountAndDevices.safari')
  ]
];
const SYSTEMS: readonly (readonly [RegExp, Name])[] = [
  [/^Mozilla\/5\.0 \(Macintosh;/, (t) => t('accountAndDevices.mac')],
  [/^Mozilla\/5\.0 \(Windows NT /, (t) => t('accountAndDevices.windows')],
  [/^Mozilla\/5\.0 \((Linux; )?Android[ ;]/, (t) => t('accountAndDevices.android')],
  [/^Mozilla\/5\.0 \(iPhone;/, (t) => t('accountAndDevices.iphone')],
  [/^Mozilla\/5\.0 \(iPad;/, (t) => t('accountAndDevices.ipad')],
  [/^Mozilla\/5\.0 \([^()]*; Linux (x86_64|aarch64)[;)]/, (t) => t('accountAndDevices.linux')]
];
/* The service keeps this many characters, so a string this long may have lost the name at its end. */
const KEPT = 200;

/** The browser and system a recorded string names; what it does not say for certain is left out. */
function named(userAgent: string) {
  const whole = userAgent.length < KEPT && /^Mozilla\/5\.0 \(/.test(userAgent);
  const nameIn = (names: typeof BROWSERS) => (whole ? names.find(([shape]) => shape.test(userAgent))?.[1] : undefined);
  return { browser: nameIn(BROWSERS), system: nameIn(SYSTEMS) };
}

/** What a sign-in's browser is called, with the recorded string under it where either half cannot be told. */
function Browser({ userAgent }: { userAgent: string | null }) {
  const t = useText();
  if (userAgent === null) return <span data-browser>{t('accountAndDevices.noBrowser')}</span>;
  const { browser, system } = named(userAgent);
  const known = browser !== undefined && system !== undefined;
  const alone = browser === undefined ? t('accountAndDevices.unknownBrowser') : browser(t);
  return (
    <>
      <span data-browser>
        {known ? t('accountAndDevices.browserOn', { browser: browser(t), system: system(t) }) : alone}
      </span>
      {known ? null : (
        <span className="wrap-anywhere text-muted-foreground" data-recorded>
          {t('accountAndDevices.browser', { browser: userAgent })}
        </span>
      )}
    </>
  );
}

/* The list as last read: undefined before the first answer, null when the service gave none. */
type Listed = readonly SignIn[] | null | undefined;

function SignInRow({ signIn, busy, end }: { signIn: SignIn; busy: boolean; end: () => void }) {
  const t = useText();
  const at = useMoment();
  const endIt = (
    <Button variant="outline" size="sm" disabled={busy} onClick={end} data-action="end-sign-in">
      {t('accountAndDevices.end')}
    </Button>
  );
  return (
    <SectionRow data-sign-in={signIn.id} actions={signIn.current ? undefined : endIt}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <Browser userAgent={signIn.userAgent} />
        <span className="text-muted-foreground">
          {t('accountAndDevices.times', { from: at(signIn.issuedAt), until: at(signIn.expiresAt) })}
        </span>
      </div>
      {signIn.current ? (
        <Badge variant="secondary" data-this-one>
          {t('accountAndDevices.thisOne')}
        </Badge>
      ) : null}
    </SectionRow>
  );
}

/** The service's list of sign-ins, read again after every ask to end one, so only its answer takes one off. */
function SignIns() {
  const t = useText();
  const [listed, setListed] = useState<Listed>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Exclude<Ending, 'ended'> | null>(null);
  const read = useCallback(() => readSignIns().then(setListed), []);
  useEffect(() => {
    void readSignIns().then(setListed);
  }, []);
  const act = async (ask: () => Promise<Ending | void>): Promise<void> => {
    setBusy(true);
    setFailed(null);
    const ending = await ask();
    await read();
    setFailed(ending === undefined || ending === ENDING.ended ? null : ending);
    setBusy(false);
  };
  const rows = listed ?? [];
  const others = rows.some((row) => !row.current);
  return (
    <div
      className="flex flex-col gap-3"
      data-sign-ins
      data-reading={listed === undefined ? true : undefined}
      data-busy={busy ? true : undefined}
    >
      {failed === null ? null : (
        <Alert data-sign-ins-said>
          <AlertDescription>
            {failed === ENDING.refused ? t('accountAndDevices.notEnded') : t('accountAndDevices.notAnswered')}
          </AlertDescription>
        </Alert>
      )}
      {listed === null ? (
        <Alert>
          <AlertDescription className="flex flex-col items-start gap-2">
            {t('accountAndDevices.unread')}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void act(async () => undefined)}
              data-action="read-sign-ins"
            >
              {t('accountAndDevices.readAgain')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <Section
          title={t('accountAndDevices.signIns')}
          loading={listed === undefined}
          empty={<EmptyState icon={UserAccountIcon}>{t('accountAndDevices.none')}</EmptyState>}
        >
          {rows.map((row) => (
            <SignInRow key={row.id} signIn={row} busy={busy} end={() => void act(() => endSignIn(row.id))} />
          ))}
        </Section>
      )}
      {others ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => void act(endOtherSignIns)}
          data-action="end-other-sign-ins"
        >
          {t('accountAndDevices.endOthers')}
        </Button>
      ) : null}
      {listed ? <p className="text-muted-foreground text-sm">{t('accountAndDevices.listIsTheServices')}</p> : null}
    </div>
  );
}

/** SETTINGS > ACCOUNT AND DEVICES: the account signed in, signing out, and the person's sign-ins. */
export function AccountAndDevices() {
  const t = useText();
  const { person, signOut } = useSession();
  const { page } = useCurrentPage();
  return (
    <div className="flex flex-col gap-6" data-screen="account-and-devices">
      <Section
        title={page.name(t)}
        description={t('accountAndDevices.signedInAs', { name: person.name })}
        list={false}
        actions={
          <Button variant="outline" size="sm" onClick={signOut} data-action="sign-out">
            {t('account.signOut')}
          </Button>
        }
      >
        {null}
      </Section>
      <SignIns />
    </div>
  );
}
