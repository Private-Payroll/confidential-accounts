/**
 * Works out which app opened this wallet, from the page's own address and the page around it. It reads the page as it
 * loads, so only a screen may import it.
 */
import { appsAnsweredAt } from 'midnight-identity/profile/apps';

/*
 * A payroll address this wallet cannot trust stops the page here. If another app's address is at fault, only that app
 * is left out.
 */
const { passkeyName, apps } = appsAnsweredAt(window.location.hostname, (why) => console.warn(why));

/** The address of the page around this one or, where the browser names none, of the page that led here. */
function openedFrom(): string | null {
  /* Absent in some browsers, empty in a window of its own, and the text `null` where the page around asked not to be named. */
  const around = (window.location.ancestorOrigins as DOMStringList | undefined)?.[0];
  if (around !== undefined && URL.canParse(around)) return around;
  return URL.canParse(document.referrer) ? new URL(document.referrer).origin : null;
}

/**
 * The one page this window answers while open: the listed app that opened it, or else payroll's; null for a wallet that
 * stands alone. It only chooses whom to listen to, so a wrong guess means that nobody is heard.
 */
export const EMBEDDER: string | null = (() => {
  const from = openedFrom();
  return (apps.find(({ origin }) => origin === from) ?? apps[0])?.origin ?? null;
})();

/** The name passkeys are made for: the site the wallet shares with payroll's page, whichever app opened this window, because a
 * passkey made for one host is refused on the other; a standalone wallet's own host. */
export const RP_ID = passkeyName;

export const ORIGIN = window.location.origin;
