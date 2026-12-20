import { accountIn, isObject, isRecord, isText, labelIn, SEAT } from './ask-common.js';
import {
  type Asking,
  type FirstSecretShown,
  type InvitedBy,
  MOST_READER_NAME,
  MOST_SECRET_READERS,
  type RecordsKeyRequest,
  RequestError,
  type SecretReaderShown
} from './ask-types.js';
import { readVaultAddress } from './company-label.js';

const HEX128 = /^[0-9a-f]{128}$/u;

/** The inviting signer an ask hands over, read whole: a schnorr committee key, a signed entry and the inviter's own
 * opening, every part lower-case hex. */
function invitedByIn(value: unknown, asks: string, nothing: string): InvitedBy {
  const v = isObject(value) ? value : {};
  const committeeKey = v['committeeKey'];
  const s = v['statement'];
  const o = v['opening'];
  const hex64 = (x: unknown): x is string => typeof x === 'string' && SEAT.test(x);
  const wallet = isObject(o) ? o['walletKey'] : undefined;
  if (
    !isObject(committeeKey) ||
    committeeKey['tag'] !== 'schnorr' ||
    !hex64(committeeKey['value']) ||
    !isObject(s) ||
    !hex64(s['account']) ||
    !hex64(s['signingKey']) ||
    !hex64(s['wrappingKey']) ||
    !hex64(s['seat']) ||
    typeof s['signature'] !== 'string' ||
    !HEX128.test(s['signature']) ||
    !isObject(o) ||
    !hex64(o['publicKey']) ||
    !hex64(o['scope']) ||
    !hex64(o['blinding']) ||
    !hex64(o['salt']) ||
    !isObject(wallet) ||
    wallet['tag'] !== 'schnorr' ||
    !hex64(wallet['value'])
  ) {
    throw new RequestError(
      'malformed-field',
      `${asks} and what it hands over as the invitation you joined by is not a signer's committee key, the entry their ` +
        `wallet signed and their own seat's opening. ${nothing}`
    );
  }
  return Object.freeze({
    committeeKey: Object.freeze({ tag: 'schnorr' as const, value: committeeKey['value'] }),
    statement: Object.freeze({
      account: s['account'],
      signingKey: s['signingKey'],
      wrappingKey: s['wrappingKey'],
      seat: s['seat'],
      signature: s['signature']
    }),
    opening: Object.freeze({
      publicKey: o['publicKey'],
      scope: o['scope'],
      blinding: o['blinding'],
      salt: o['salt'],
      walletKey: Object.freeze({ tag: 'schnorr' as const, value: wallet['value'] })
    })
  });
}

/** A reader's name as asked: none when absent, the name when it reads as one, or null for anything else. */
const readerNameOf = (r: Record<string, unknown>): { name?: string } | null => {
  if (!('name' in r)) return {};
  const name = r['name'];
  return isText(name, MOST_READER_NAME) ? { name } : null;
};

/** The readers of a vault's first secret, read whole: one to `MOST_SECRET_READERS` records keys, each with at most a
 * short name, no key twice; anything else refuses the ask, so the person never sees a list the page did not mean. */
function firstSecretIn(value: unknown, asks: string, nothing: string): FirstSecretShown {
  const malformed = (): RequestError =>
    new RequestError(
      'malformed-field',
      `${asks} and says who will hold the secret of the vault it names by something that is not a list of keys, each with ` +
        `at most a name. ${nothing}`
    );
  const readers = isRecord(value) ? value['readers'] : undefined;
  if (!Array.isArray(readers) || readers.length === 0 || readers.length > MOST_SECRET_READERS) throw malformed();
  const seen = new Set<string>();
  const shown: SecretReaderShown[] = [];
  for (const r of readers as unknown[]) {
    if (!isObject(r) || typeof r['key'] !== 'string') throw malformed();
    const key = r['key'].toLowerCase();
    const name = readerNameOf(r);
    if (!SEAT.test(key) || seen.has(key) || name === null) throw malformed();
    seen.add(key);
    shown.push(Object.freeze({ key, ...name }));
  }
  return Object.freeze({ readers: Object.freeze(shown) });
}

/** A records-key ask, read whole: a label, the account that carries it, and one seat. */
export function recordsKeyAskOf(body: Record<string, unknown>, asking: Asking): RecordsKeyRequest {
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-records-key',
      "this asks your wallet to sign your records key for your seat on a company's account, and it also carries a list " +
        'of details to hand over. Those are two different powers and this wallet will not approve them behind one ' +
        'press, so the whole request is refused. Nothing has been shown to them and nothing has been signed.'
    );
  }
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-records-key',
      'this asks your wallet to sign your records key, and it also names a key to seal an answer to. The answer is ' +
        'handed back to the page that asked, so the key is refused rather than ignored. Nothing has been shown to ' +
        'them and nothing has been signed.'
    );
  }
  const asks = 'this asks your wallet to sign your records key for a company';
  const nothing = 'Nothing has been shown to them and nothing has been signed.';
  const company = labelIn(body['company'], asks, nothing);
  const account = accountIn(body['account'], asks, nothing);
  const seat = body['seat'];
  if (typeof seat !== 'string' || !SEAT.test(seat)) {
    throw new RequestError(
      'not-a-seat',
      `${asks} and names your seat on its account by something that is not one (64 lower-case hex characters). ${nothing}`
    );
  }
  let signingKey: string | undefined;
  if ('signingKey' in body) {
    const k = body['signingKey'];
    if (typeof k !== 'string' || !SEAT.test(k)) {
      throw new RequestError(
        'malformed-field',
        `${asks} and names the key your filings are signed with by something that is not one (64 lower-case hex characters). ${nothing}`
      );
    }
    signingKey = k;
  }
  const withKey = {
    ...(signingKey === undefined ? {} : { signingKey }),
    ...('invitedBy' in body ? { invitedBy: invitedByIn(body['invitedBy'], asks, nothing) } : {})
  };
  if (!('vault' in body)) {
    if ('firstSecret' in body) {
      throw new RequestError(
        'malformed-field',
        `${asks}, and names who will hold a vault's secret but no vault. ${nothing}`
      );
    }
    return Object.freeze({ ...asking, kind: 'records-key' as const, company, account, seat, ...withKey });
  }
  const vault = readVaultAddress(body['vault']);
  if (vault === null || String(vault) === String(account)) {
    throw new RequestError(
      'not-a-vault-address',
      `${asks} and names one of its vaults by something that is not a vault's address on the chain. ${nothing}`
    );
  }
  const forFirstSecret =
    'firstSecret' in body ? { firstSecret: firstSecretIn(body['firstSecret'], asks, nothing) } : {};
  return Object.freeze({
    ...asking,
    kind: 'records-key' as const,
    company,
    account,
    seat,
    vault,
    ...withKey,
    ...forFirstSecret
  });
}
