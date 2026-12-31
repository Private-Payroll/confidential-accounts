/** The wallet asked, in a frame nobody sees, for what it answers with no press. */
import { passedOn } from './wallet-frame.js';
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/** What this file needs of the page's document to make a frame nobody sees. */
interface QuietDocument {
  createElement(tag: 'iframe'): HTMLIFrameElement;
  readonly body: Pick<HTMLElement, 'appendChild' | 'removeChild' | 'contains'>;
}

/**
 * The wallet asked for facts that are public on the chain, which it answers with no press and still locked: in a hidden
 * frame made for the one ask and taken away with it, so the wallet the person sees is never touched by it.
 */
export function walletQuietlyInThisPage(
  view: Pick<Openable, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>,
  doc: QuietDocument = document
): Openable {
  return {
    ...passedOn(view),
    open(url: string): WalletWindow | null {
      const element = doc.createElement('iframe');
      element.hidden = true;
      element.setAttribute('aria-hidden', 'true');
      element.setAttribute('tabindex', '-1');
      element.style.display = 'none';
      element.src = url;
      doc.body.appendChild(element);
      const target = element.contentWindow;
      if (target === null) {
        doc.body.removeChild(element);
        return null;
      }
      let gone = false;
      return {
        postMessage: (message, targetOrigin) => target.postMessage(message, targetOrigin),
        messageSource: target,
        close: () => {
          if (gone) return;
          gone = true;
          if (doc.body.contains(element)) doc.body.removeChild(element);
        },
        get closed(): boolean {
          return gone;
        }
      };
    }
  };
}
