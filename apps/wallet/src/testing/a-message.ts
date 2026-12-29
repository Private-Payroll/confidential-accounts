/** Window messages as a browser would deliver them, for tests. */
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';

/** A message as the browser delivers it from another window. jsdom takes no stand-in as a source, so it is set after. */
export function messageFrom(source: unknown, origin: string, data: unknown): MessageEvent {
  const event = new MessageEvent('message', { origin, data });
  Object.defineProperty(event, 'source', { value: source });
  return event;
}

const isDisclosure = (message: unknown): message is DisclosureResponse =>
  typeof message === 'object' && message !== null && 'payload' in message;

/** The last of the messages sent, which a test expects to be a signed answer. */
export function disclosureIn(sent: readonly { readonly message: unknown }[]): DisclosureResponse {
  const last = sent.at(-1)?.message;
  if (!isDisclosure(last)) throw new Error('the last message sent is no signed answer');
  return last;
}
