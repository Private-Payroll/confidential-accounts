import { accountIn, CONTRACT_ADDRESS, isObject, labelIn, PERSON, RECORD_ID } from './ask-common.js';
import {
  type Asking,
  type CommitteeAsk,
  type CommitteeAsking,
  type CommitteeOnTheWire,
  type JoiningSignatureOnTheWire,
  RequestError,
  type SuperAdminChangeOnTheWire,
  type SuperAdminRequestAsk
} from './ask-types.js';
import { COMMITTEE_KEY, committeeInstallRefusals } from './committee-install.js';
import { type AccountAddress, readAccountAddress, readVaultAddress, type VaultAddress } from './company-label.js';

/** The most contracts one committee change is signed for in one press. */
const MAX_CONTRACTS = 64;
/** The most keys a committee on this wire may list. */
const MAX_COMMITTEE = 64;
const COUNTER = /^[0-9]{1,20}$/u;

const notACommitteeChange = (why: string): RequestError =>
  new RequestError(
    'not-a-committee-change',
    `this asks your wallet to sign a change to who holds a company's rules, and ${why}. Nothing has been shown to ` +
      'them and nothing has been signed.'
  );

/** A committee as this wire carries it, folded to lower case and judged by `committeeInstallRefusals`; with `heldNow`
 * it is one a contract holds now, where a key listed twice is read, not refused. */
function committeeOnTheWire(value: unknown, which: string, heldNow = false): CommitteeOnTheWire {
  if (!isObject(value)) throw notACommitteeChange(`${which} is not a committee`);
  const v = value;
  const keys = v['committee'];
  const threshold = v['threshold'];
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_COMMITTEE) {
    throw notACommitteeChange(`${which} lists no keys, or more than ${MAX_COMMITTEE}`);
  }
  /* The one rule judges every key, so this wallet signs exactly what every other door would install. */
  const refused = committeeInstallRefusals(keys, threshold).filter(
    (r) => !(heldNow && r.code === 'repeated-committee-member')
  )[0];
  if (refused !== undefined)
    throw notACommitteeChange(`${which} is not a committee a contract may hold: ${refused.why.replace(/\.$/u, '')}`);
  const committee = keys.map((k: { value: string }) =>
    Object.freeze({ tag: 'schnorr' as const, value: k.value.toLowerCase() })
  );
  // The one rule refuses any threshold that is not a whole number, so this reads the number it already judged.
  return Object.freeze({ committee: Object.freeze(committee), threshold: Number(threshold) });
}

const SALT_HEX = /^[0-9a-fA-F]{64}$/u;
const BYTES_HEX = /^(?:[0-9a-f]{2})+$/u;
const SIGNATURE_HEX = /^[0-9a-fA-F]{128}$/u;
/** The longest change of the super admins, in bytes, this wallet reads; one naming the most contracts and keys is far shorter. */
const MOST_CHANGE_BYTES = 64 * 1024;

/** The fields that say which press a committee ask is. Each press carries exactly its own, and an ask carrying any other mixture is refused. */
const PRESS_FIELDS = ['to', 'change', 'salt', 'changeBytes', 'joined', 'joining', 'record', 'user'] as const;
const PRESS_NAMES: readonly CommitteeAsk['press'][] = ['hand-over', 'super-admins', 'join', 'request'];
const PRESSES: Readonly<Record<CommitteeAsk['press'], readonly (typeof PRESS_FIELDS)[number][]>> = {
  'hand-over': ['to'],
  'super-admins': ['change', 'salt', 'changeBytes', 'joined'],
  join: ['change', 'salt', 'changeBytes', 'joining'],
  request: ['record', 'user']
};

function pressOf(body: Record<string, unknown>): CommitteeAsk['press'] {
  const present = PRESS_FIELDS.filter((f) => body[f] !== undefined);
  const found = PRESS_NAMES.find(
    (p) => PRESSES[p].length === present.length && PRESSES[p].every((f) => present.includes(f))
  );
  if (found === undefined) {
    throw notACommitteeChange(
      'it is none of the four things this wallet signs for a committee - a hand-over, a change of the ' +
        "super admins, a joining key's own signature, or a super admin's request to the company's service - but a mixture of " +
        'them, or one with a part missing'
    );
  }
  return found;
}

/** A list read whole: refused when it is not a list, is longer than `most`, or has a gap in it. */
function denseList(value: unknown, most: number, which: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length > most)
    throw notACommitteeChange(`${which} are not a list of at most ${most}`);
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) throw notACommitteeChange(`${which} have a gap in them`);
  }
  return value;
}

/** One contract as an ask names it: a vault may be at counter 0, the account only from 1, once its creation finished;
 * the address decides which, so the account's own address called a vault is refused. */
function contractEntryOf(
  c: unknown,
  account: AccountAddress,
  seen: Set<string>
): {
  contract: 'account' | 'vault';
  address: AccountAddress | VaultAddress;
  counter: string;
  entry: Record<string, unknown>;
} {
  if (!isObject(c)) throw notACommitteeChange('one of the contracts is not readable');
  const entry = c;
  const contract = entry['contract'];
  const address = entry['address'];
  const counter = entry['counter'];
  if (contract !== 'account' && contract !== 'vault') {
    throw notACommitteeChange("one of the contracts is neither the company's account nor one of its vaults");
  }
  if (typeof address !== 'string' || !CONTRACT_ADDRESS.test(address)) {
    throw notACommitteeChange('one of the contracts is not named by a sixty-four character address');
  }
  const folded = address.toLowerCase();
  /* The company's account is the one the ask names beside the label, and no
   * other: the label is read off that account before anything is signed. */
  if (contract === 'account' && folded !== account) {
    throw notACommitteeChange("the account it changes is not the account it names as carrying the company's label");
  }
  if (contract === 'vault' && folded === account) {
    throw notACommitteeChange("it calls the company's account a vault, so the account's own rules would be skipped");
  }
  if (typeof counter !== 'string' || !COUNTER.test(counter) || BigInt(counter) < (contract === 'vault' ? 0n : 1n)) {
    throw notACommitteeChange(
      contract === 'vault'
        ? 'one of the vaults names no counter it can be at'
        : "the company's account is not finished being created, so who holds it cannot be changed yet"
    );
  }
  if (seen.has(folded)) throw notACommitteeChange('it names one contract twice');
  seen.add(folded);
  const named = contract === 'account' ? readAccountAddress(folded) : readVaultAddress(folded);
  if (named === null) throw notACommitteeChange('one of the contracts is not named by a sixty-four character address');
  return { contract, address: named, counter: BigInt(counter).toString(), entry };
}

/** The contracts a hand-over or a change of the super admins asks to be signed: never empty, no address twice, at most one account. */
function contractsAskedOf<T>(
  value: unknown,
  account: AccountAddress,
  read: (e: ReturnType<typeof contractEntryOf>) => T
): readonly T[] {
  if (!Array.isArray(value) || value.length === 0)
    throw notACommitteeChange(`it names no contract to change, or more than ${MAX_CONTRACTS}`);
  const seen = new Set<string>();
  const parsed = denseList(value, MAX_CONTRACTS, 'the contracts it names').map((c) =>
    contractEntryOf(c, account, seen)
  );
  if (parsed.filter((c) => c.contract === 'account').length > 1)
    throw notACommitteeChange('it names more than one company account');
  return Object.freeze(parsed.map(read));
}

/** A change of the super admins, read whole: both committees, and each contract it moves, the account first and only first. */
function superAdminChangeOf(
  value: unknown,
  account: AccountAddress
): { change: SuperAdminChangeOnTheWire; to: CommitteeOnTheWire } {
  if (!isObject(value)) throw notACommitteeChange('the change it names is not readable');
  const v = value;
  if (v['kind'] !== 'super-admins')
    throw notACommitteeChange('the change it names is not a change of the super admins');
  const from = committeeOnTheWire(v['from'], 'the committee the change replaces', true);
  const to = committeeOnTheWire(
    { committee: v['committee'], threshold: v['threshold'] },
    'the committee the change installs'
  );
  if (!Array.isArray(v['contracts']) || v['contracts'].length === 0)
    throw notACommitteeChange('the change names no contract it moves');
  const seen = new Set<string>();
  const contracts = denseList(v['contracts'], MAX_CONTRACTS, 'the contracts the change moves').map((c, i) => {
    const e = contractEntryOf(c, account, seen);
    if ((e.contract === 'account') !== (i === 0))
      throw notACommitteeChange("the change does not name the company's account first, and only first");
    return Object.freeze({ contract: e.contract, address: e.address as string, counter: e.counter });
  });
  return {
    change: Object.freeze({
      kind: 'super-admins' as const,
      from,
      committee: to.committee,
      threshold: to.threshold,
      contracts: Object.freeze(contracts)
    }),
    to
  };
}

/** Every joining key's own signature an ask carries: a schnorr key and sixty-four bytes of signature, no key twice. */
function joinedOf(value: unknown): readonly JoiningSignatureOnTheWire[] {
  const seen = new Set<string>();
  return Object.freeze(
    denseList(value, MAX_COMMITTEE, "its joining keys' signatures").map((j) => {
      const e: Record<string, unknown> = isObject(j) ? j : {};
      const key = e['key'];
      const signature = e['signature'];
      if (
        !isObject(key) ||
        key['tag'] !== 'schnorr' ||
        typeof key['value'] !== 'string' ||
        !COMMITTEE_KEY.test(key['value']) ||
        typeof signature !== 'string' ||
        !SIGNATURE_HEX.test(signature)
      ) {
        throw notACommitteeChange("one of its joining keys' signatures is not a schnorr key and a signature");
      }
      const folded = key['value'].toLowerCase();
      if (seen.has(folded)) throw notACommitteeChange('it carries two signatures for one joining key');
      seen.add(folded);
      return Object.freeze({
        key: Object.freeze({ tag: 'schnorr' as const, value: folded }),
        signature: signature.toLowerCase()
      });
    })
  );
}

/** A committee ask read whole, as exactly one of its presses: every committee one the install rule allows, every
 * contract named once with a counter; nothing in it is believed until the wallet reads the chain. */
export function committeeChangeOf(body: Record<string, unknown>, asking: Asking): CommitteeAsk {
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-committee-change',
      "this asks your wallet to sign a change to who holds a company's rules, and it also carries a list of " +
        'details to hand over. Those are two different powers and this wallet will not approve them behind one ' +
        'press, so the whole request is refused. Nothing has been shown to them and nothing has been signed.'
    );
  }
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-committee-change',
      "this asks your wallet to sign a change to who holds a company's rules, and it also names a key to seal an " +
        'answer to. The signatures are handed back to the page that asked, so the key is refused rather than ' +
        'ignored. Nothing has been shown to them and nothing has been signed.'
    );
  }
  const committeeAsks = "this asks your wallet to sign a change to who holds a company's rules";
  const committeeNothing = 'Nothing has been shown to them and nothing has been signed.';
  const company = labelIn(body['company'], committeeAsks, committeeNothing);
  const account = accountIn(body['account'], committeeAsks, committeeNothing);
  const press = pressOf(body);
  const head = { ...asking, kind: 'committee' as const, company, account };
  if (press === 'request') return superAdminRequestOf(body, head);
  if ((press === 'join') !== (body['contracts'] === undefined)) {
    throw notACommitteeChange(
      press === 'join'
        ? "a joining key's own signature names no contract to sign, and this one does"
        : `it names no contract to change, or more than ${MAX_CONTRACTS}`
    );
  }
  if (press === 'hand-over') {
    const to = committeeOnTheWire(body['to'], 'the committee to install');
    const contracts = contractsAskedOf(body['contracts'], account, (e) =>
      Object.freeze({
        contract: e.contract,
        address: e.address,
        counter: e.counter,
        now: committeeOnTheWire(e.entry['now'], 'the committee a contract is held by now', true)
      })
    );
    return Object.freeze({ ...head, press, to, contracts });
  }
  const { change, to } = superAdminChangeOf(body['change'], account);
  const salt = body['salt'];
  if (typeof salt !== 'string' || !SALT_HEX.test(salt))
    throw notACommitteeChange("the change's salt is not thirty-two bytes of hex");
  const changeBytes = typeof body['changeBytes'] === 'string' ? body['changeBytes'].toLowerCase() : null;
  if (changeBytes === null || !BYTES_HEX.test(changeBytes) || changeBytes.length > 2 * MOST_CHANGE_BYTES) {
    throw notACommitteeChange("the change's bytes are not bytes in hex");
  }
  const named = { ...head, change, salt: salt.toLowerCase(), changeBytes, to };
  if (press === 'join') {
    if (body['joining'] !== true)
      throw notACommitteeChange("it does not say plainly that it asks for a joining key's own signature");
    return Object.freeze({ ...named, press });
  }
  const joined = joinedOf(body['joined']);
  const contracts = contractsAskedOf(body['contracts'], account, (e) =>
    Object.freeze({ contract: e.contract, address: e.address, counter: e.counter })
  );
  if (contracts.some((c) => !change.contracts.some((n) => n.address === c.address && n.contract === c.contract))) {
    throw notACommitteeChange('it asks for a signature on a contract the change does not name');
  }
  return Object.freeze({ ...named, press, joined, contracts });
}

/** The request press: which company at the service, and which person signed in there, the wallet signs for. It names
 * no contract, so nothing on the chain changes by it. */
function superAdminRequestOf(body: Record<string, unknown>, head: CommitteeAsking): SuperAdminRequestAsk {
  if (body['contracts'] !== undefined)
    throw notACommitteeChange("a request to the company's service names no contract to sign, and this one does");
  const record = body['record'];
  const user = body['user'];
  if (typeof record !== 'string' || !RECORD_ID.test(record))
    throw notACommitteeChange('it does not name the company as the service records it');
  if (typeof user !== 'string' || !PERSON.test(user))
    throw notACommitteeChange('it does not name the person signed in at the service');
  return Object.freeze({ ...head, press: 'request' as const, record, user });
}
