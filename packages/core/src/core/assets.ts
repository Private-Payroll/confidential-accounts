/**
 * The asset registry, the one place that knows a token's decimals; an asset is its 32-byte ledger token, in both forms.
 * Every amount is an integer in the asset's smallest unit, never a float; nothing about an asset is secret.
 */

import { NETWORK as THE_NETWORK_THIS_BUILD_IS_ON } from 'midnight-identity/network';

import { isNetworkId, NETWORK_IDS, type NetworkKind, networkRecord } from './networks.js';

/** An asset's identity: its ledger token as 64 lower-case hex characters, the same for its private notes and public balance. */
export type AssetId = string;

/** Whether a value is an asset identity: 64 lower-case hex characters. */
export const isAssetId = (value: unknown): value is AssetId =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export interface Asset {
  /** The asset's ledger token, its identity everywhere. */
  code: AssetId;
  /** What a screen shows for this token, such as `NIGHT` or `tUSD`. Never the token itself. */
  symbol: string;
  name: string;
  /** How many of the smallest unit make one whole unit, as a power of ten; kept on the asset and nowhere else. */
  decimals: number;
  /** Which forms this token takes on Midnight, each `code` itself or `null`; a row stating another token or neither is refused. */
  ledger: LedgerIdentity;
  /** Off means the asset exists and cannot be used; never delete a row, as sealed records that name it must stay readable. */
  enabled: boolean;
  sortOrder: number;
}

/** The two forms money takes on Midnight: private notes, or a public balance. */
export type LedgerForm = 'shielded' | 'unshielded';

/** An asset's token in each form (its `code`), or `null` where it has no such form. */
export interface LedgerIdentity {
  readonly shielded: string | null;
  readonly unshielded: string | null;
}

/**
 * The ledger's own token type for NIGHT, unshielded by definition, written out so the page loads no ledger WebAssembly.
 * `ledger-token.test.ts` reads `nativeToken().raw` from the ledger and fails the day the two differ.
 */
export const NIGHT: AssetId = '0000000000000000000000000000000000000000000000000000000000000000';

const NIGHT_ON_THE_LEDGER: LedgerIdentity = Object.freeze({
  shielded: null,
  unshielded: NIGHT
});

/**
 * The asset a governance round moves, which is none: the bytes of `NONE`, zero padded, no ledger token.
 * Never in the registry: nothing may be denominated in it, and `require` refuses it like any unknown token.
 */
export const NO_ASSET: AssetId = '4e4f4e4500000000000000000000000000000000000000000000000000000000';

/**
 * The test token a network's record names, or `null` for a network with no record or no test token.
 * It is the only asset here that can be paid privately, worthless on purpose, and its colour is a real mint on that chain.
 */
export const testTokenOn = (network: string): AssetId | null =>
  isNetworkId(network) ? networkRecord(network).testToken : null;

/** Every test colour any record names: a test token is one some test network minted, refused on every other. */
const TEST_TOKENS: readonly AssetId[] = Object.freeze(
  NETWORK_IDS.filter((id) => networkRecord(id).kind === 'test')
    .map((id) => networkRecord(id).testToken)
    .filter((t): t is AssetId => t !== null)
);

/** The networks whose record names a test token, read off the records. */
export const NETWORKS_WITH_A_TEST_TOKEN: readonly string[] = Object.freeze(
  NETWORK_IDS.filter((id) => testTokenOn(id) !== null)
);

/** The two conditions as a function of their two values, so the `kind` check can be watched refusing on its own. */
export const aTestAssetMayExistOnAKindOf = (kind: NetworkKind, network: string): boolean =>
  kind === 'test' && testTokenOn(network) !== null;

/**
 * Whether a test asset may exist on a network: only one with a record, of kind `test`, where a test token was minted.
 * Compiled in from `midnight-identity/network` and never configured: add no override of any kind.
 */
export const aTestAssetMayExistOn = (network: string): boolean =>
  isNetworkId(network) && aTestAssetMayExistOnAKindOf(networkRecord(network).kind, network);

/** Whether a token is the test token of any test network, not only of the one this build is on. */
export const isATestAsset = (code: AssetId): boolean => TEST_TOKENS.includes(code);

/** The test rows a network gets, all of them or none, as a function of the network name alone. */
export function testAssetsFor(network: string): readonly Asset[] {
  const colour = testTokenOn(network);
  if (colour === null || !aTestAssetMayExistOn(network)) return [];
  return [
    {
      code: colour,
      symbol: 'tUSD',
      name: 'Test Dollar',
      decimals: 6,
      ledger: Object.freeze({ shielded: colour, unshielded: null }),
      enabled: true,
      sortOrder: 90
    }
  ];
}

/**
 * The registry every build runs on: the ledger tokens a vault can hold, in the forms they take.
 * The test settlement asset is appended by the network (`testAssetsFor`), never by hand.
 */
export const SEED_ASSETS: readonly Asset[] = Object.freeze([
  {
    code: NIGHT,
    symbol: 'NIGHT',
    name: 'Night',
    decimals: 6,
    ledger: NIGHT_ON_THE_LEDGER,
    enabled: true,
    sortOrder: 50
  },
  ...testAssetsFor(THE_NETWORK_THIS_BUILD_IS_ON)
] as const);

/** Whether money in an asset can be paid privately; `why` is customer-facing copy shown beside the option that is shut. */
export type PrivateForm = { readonly of: 'available' } | { readonly of: 'not-yet'; readonly why: string };

/** Whether an asset can be paid privately, read off its row: yes exactly when it states a shielded token; NIGHT never. */
export function privateForm(asset: Asset): PrivateForm {
  /* Available means the asset has a private token; whether a vault holds any is asked at payment. */
  if (ledgerFormOf(asset, 'shielded').of === 'token') return { of: 'available' };
  /* `why` says what the public side costs and promises nothing: no converter is deployed. */
  return {
    of: 'not-yet',
    why: `${asset.symbol} can only be paid publicly. Anyone can read the recipient's address and the amount.`
  };
}

export interface AssetRegistry {
  /** Every asset, enabled or not. A held asset must stay resolvable forever. */
  all(): Asset[];
  /** The assets a person may choose from today. */
  enabled(): Asset[];
  find(code: AssetId): Asset | null;
  /** Throws with a readable message. Use this at every boundary. */
  require(code: AssetId): Asset;
}

export class StaticAssetRegistry implements AssetRegistry {
  private byCode: Map<AssetId, Asset>;

  constructor(assets: readonly Asset[] = SEED_ASSETS) {
    refuseAnAmbiguousLedgerIdentity(assets);
    refuseATestAssetOffItsNetwork(assets, THE_NETWORK_THIS_BUILD_IS_ON);
    this.byCode = new Map(assets.map((a) => [a.code, { ...a, ledger: Object.freeze({ ...a.ledger }) }]));
  }

  all(): Asset[] {
    return [...this.byCode.values()].sort((a, b) => a.sortOrder - b.sortOrder);
  }

  enabled(): Asset[] {
    return this.all().filter((a) => a.enabled);
  }

  find(code: AssetId): Asset | null {
    return this.byCode.get(code) ?? null;
  }

  require(code: AssetId): Asset {
    const a = this.find(code);
    if (!a) {
      throw new Error(
        `no asset in the registry is the token "${code}". Assets come from the registry, and an ` +
          'amount without one has no decimal place, so there is no safe default to fall back to.'
      );
    }
    return a;
  }
}

/** The registry every caller gets unless it is handed another one. */
export const assets: AssetRegistry = new StaticAssetRegistry();

/** What a person is shown for a token: its symbol, never the token; an unknown token and `NO_ASSET` are named as such. */
export function symbolOf(code: AssetId, registry: AssetRegistry = assets): string {
  return (code === NO_ASSET ? null : registry.find(code)?.symbol) ?? 'a token this app does not know';
}

/** How an asset reaches the contract: the 32 bytes of its token, one definition as `assetKeyOf` needs them identical. */
const ASSET_ID_BYTES = 32;

export function assetIdBytes(id: AssetId): Uint8Array {
  if (!isAssetId(id)) {
    throw new Error(
      `"${String(id)}" is not an asset. An asset is its ledger token, written as 64 lower-case hex ` +
        'characters, and any other spelling of a token is money nobody holds.'
    );
  }
  const out = new Uint8Array(ASSET_ID_BYTES);
  for (let i = 0; i < ASSET_ID_BYTES; i++) out[i] = parseInt(id.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** An asset as hex: its token, which a run's root commits to and a spending policy is keyed by; refused as `assetIdBytes` refuses. */
export function assetIdHex(id: AssetId): string {
  assetIdBytes(id);
  return id;
}

/** Refuses `NO_ASSET` as the asset of a payment: a round that pays somebody names the token it pays in. */
export function refuseNoAssetAsPayment(id: AssetId): void {
  if (id === NO_ASSET) {
    throw new Error('a payment has to name the token it pays in, and this one names no asset. Nothing was built.');
  }
}

/** The token a row states for one form, as it came: a row read from outside may state anything or nothing. */
function statedToken(identity: object, form: LedgerForm): unknown {
  if (form === 'shielded') return 'shielded' in identity ? identity.shielded : undefined;
  return 'unshielded' in identity ? identity.unshielded : undefined;
}

/** Refuses a registry where a row is not a token, two rows are one token, a form names another, or a row lacks a form or symbol. */
function refuseAnAmbiguousLedgerIdentity(rows: readonly Asset[]): void {
  const seen = new Map<string, string>();
  for (const row of rows) {
    const label = typeof row?.symbol === 'string' && row.symbol.trim() !== '' ? row.symbol : String(row?.code);
    if (!isAssetId(row?.code)) {
      throw new Error(
        `${label}'s token is not 64 lower-case hex characters. An asset is its ledger token, ` +
          'compared byte for byte, so any other spelling of it is money nobody holds.'
      );
    }
    if (row.code === NO_ASSET) {
      throw new Error(`${label} is the marker for no asset, which is no token and cannot be a row.`);
    }
    if (typeof row.symbol !== 'string' || row.symbol.trim() === '') {
      throw new Error(`the token ${row.code} has no symbol, so a screen would have nothing to call it.`);
    }
    const identity: unknown = row.ledger;
    if (identity === null || typeof identity !== 'object') {
      throw new Error(
        `${label} does not say what the ledger calls it. Every asset states its token for each ` +
          'form it has, or null where it has no such form, so that no payment has to guess.'
      );
    }
    let forms = 0;
    for (const form of ['shielded', 'unshielded'] as const) {
      const token = statedToken(identity, form);
      if (token === null) continue;
      if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
        throw new Error(
          `${label}'s ${formWord(form)} token is not 64 lower-case hex characters. A token is ` +
            'compared byte for byte, so any other spelling of it is money nobody holds.'
        );
      }
      if (token !== row.code) {
        throw new Error(
          `${label}'s ${formWord(form)} form names a different token from the asset itself. The ledger ` +
            'names both forms of a token by the same token type, so a payment committing to one ' +
            'would move the other.'
        );
      }
      forms += 1;
    }
    if (forms === 0) {
      throw new Error(
        `${label} has no form on Midnight, private or public, so no vault can hold it. Only a token ` +
          'a vault can hold is an asset.'
      );
    }
    const other = seen.get(row.code);
    if (other !== undefined) {
      throw new Error(
        `${other} and ${label} are the same token. They would be two names for one balance, so a ` +
          'vault holding either would read as holding both.'
      );
    }
    seen.set(row.code, label);
  }
}

/**
 * Refuses a registry carrying a test asset on a network that may not have one: every colour but the one minted here.
 * It throws rather than dropping the row, so a worthless token a network away from real pay stops the process starting.
 */
export function refuseATestAssetOffItsNetwork(rows: readonly Asset[], network: string): void {
  const here = aTestAssetMayExistOn(network) ? testTokenOn(network) : null;
  const found = rows.filter((r) => isATestAsset(r?.code) && r.code !== here);
  if (found.length === 0) return;
  const mintedOn = (code: AssetId): string =>
    NETWORKS_WITH_A_TEST_TOKEN.filter((id) => testTokenOn(id) === code).join(', ');
  throw new Error(
    `${found.map((r) => r.symbol ?? r.code).join(', ')} ${found.length === 1 ? 'is a test asset' : 'are test assets'} ` +
      `(${found.map((r) => `${r.symbol ?? r.code} minted on ${mintedOn(r.code)}`).join('; ')}) and this build is ` +
      `on "${network}". ` +
      'A test asset is backed by nothing, so a payroll run settling in one pays real people nothing ' +
      'at all, with real approvals behind it and no way back. It exists only on the network that ' +
      "minted it, and only where that network's own record says no real money settles. Remove the " +
      'row, or run this build on the network that minted it; there is no setting that permits it ' +
      'and none may be added.'
  );
}

/*
 * Function declarations rather than constants: the default registry below is
 * built while this module loads, before a constant declared here would exist.
 */
function formWord(form: LedgerForm): string {
  return form === 'shielded' ? 'private' : 'public';
}

/** What the ledger calls an asset in one form, or that it has no such form, read off the asset's own row. */
export type LedgerAnswer =
  { readonly of: 'token'; readonly token: string } | { readonly of: 'no-such-form'; readonly why: string };

/** Why money in `asset` cannot reach an address of one `kind`, or null when it can; one rule for service and device. */
export function whyTheMoneyCannotReach(asset: Asset, kind: LedgerForm): string | null {
  const other: LedgerForm = kind === 'shielded' ? 'unshielded' : 'shielded';
  if (ledgerFormOf(asset, kind).of === 'token' || ledgerFormOf(asset, other).of !== 'token') return null;
  return (
    `${asset.symbol} can only be paid to a ${kind === 'shielded' ? 'public' : 'private'} ` +
    `address, and the address that arrived is a ${kind === 'shielded' ? 'private' : 'public'} one. ` +
    'Nothing has been paid.'
  );
}

export function ledgerFormOf(asset: Asset, form: LedgerForm): LedgerAnswer {
  if (form !== 'shielded' && form !== 'unshielded') {
    throw new Error(`"${String(form)}" is not a form money takes on Midnight; it is private or public.`);
  }
  const identity: unknown = asset.ledger;
  const stated = (f: LedgerForm): unknown =>
    typeof identity === 'object' && identity !== null ? statedToken(identity, f) : undefined;
  const token = stated(form);
  if (typeof token === 'string') return { of: 'token', token };
  if (token !== null) {
    throw new Error(
      `${asset.symbol} does not say whether it has a ${formWord(form)} form, so no payment in it ` +
        'can name its money. Its row states a token or null for each form.'
    );
  }
  const other: LedgerForm = form === 'shielded' ? 'unshielded' : 'shielded';
  const why =
    typeof stated(other) === 'string'
      ? `${asset.symbol} has no ${formWord(form)} form on Midnight, so no vault can hold it ` +
        `${formWord(form)}ly and no ${formWord(form)} payment in it can be made. It has a ` +
        `${formWord(other)} form only.`
      : `${asset.symbol} has no form on Midnight, private or public, so no vault can hold it and no ` +
        'payment in it can be made out of one.';
  return { of: 'no-such-form', why };
}

/** The token a payment in an asset moves in its payee's form; where there is none it refuses, naming the assets that have one. */
export function ledgerTokenOf(code: AssetId, form: LedgerForm, registry: AssetRegistry = assets): string {
  const answer = ledgerFormOf(registry.require(code), form);
  if (answer.of === 'token') return answer.token;
  const payable = registry
    .enabled()
    .filter((a) => ledgerFormOf(a, form).of === 'token')
    .map((a) => a.symbol);
  throw new Error(
    `${answer.why} ${
      payable.length === 0
        ? `No asset has a ${formWord(form)} form yet.`
        : `Assets that have a ${formWord(form)} form: ${payable.join(', ')}.`
    }`
  );
}

/** Why a typed amount was not read, beside the sentence that says it. */
export class AmountNotRead extends Error {
  override readonly name = 'AmountNotRead';
  readonly why: 'not-a-number' | 'too-many-decimals';

  constructor(why: AmountNotRead['why'], message: string) {
    super(message);
    this.why = why;
  }
}

/**
 * Turns what a person typed into an integer in the asset's smallest unit, strictly.
 * Refuses separators ("5,000.00"), more decimals than the asset has, exponents and negatives, rather than round.
 * @throws AmountNotRead
 */
export function parseAmount(text: string, asset: Pick<Asset, 'symbol' | 'decimals'>): bigint {
  const trimmed = text.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new AmountNotRead(
      'not-a-number',
      `"${text}" is not a plain decimal amount. Write digits and at most one point — no ` +
        'separators, no exponent, no sign.'
    );
  }
  const [whole, fraction = ''] = trimmed.split('.');
  if (fraction.length > asset.decimals) {
    throw new AmountNotRead(
      'too-many-decimals',
      `${asset.symbol} has ${asset.decimals} decimal ${asset.decimals === 1 ? 'place' : 'places'}, ` +
        `and "${text}" has ${fraction.length}. Rounding somebody's pay without being asked is ` +
        'not something this will do quietly.'
    );
  }
  return BigInt(whole + fraction.padEnd(asset.decimals, '0'));
}

/** Turns an integer in the smallest unit back into text, always with every decimal place the asset has. */
export function formatAmount(value: bigint, asset: Pick<Asset, 'decimals'>): string {
  if (value < 0n) throw new Error('amounts are never negative');
  if (asset.decimals === 0) return value.toString();
  const digits = value.toString().padStart(asset.decimals + 1, '0');
  const cut = digits.length - asset.decimals;
  return `${digits.slice(0, cut)}.${digits.slice(cut)}`;
}

/** The same text with no zeros at the end of its fraction, as a person would type it. */
export function figureOf(value: bigint, decimals: number): string {
  const figure = formatAmount(value, { decimals });
  /* With no decimals its zeros are part of the count. */
  return decimals === 0 ? figure : figure.replace(/\.?0+$/u, '');
}

/** Adds up amounts of one asset; add no function that sums amounts of different assets. */
export const sumAmounts = (xs: readonly bigint[]): bigint => xs.reduce((a, b) => a + b, 0n);

/** The largest amount any change may carry, the contract's `Uint<128>`; kept here because the core may not import the bindings. */
export const MAX_CHANGE_AMOUNT = (1n << 128n) - 1n;

/** The sum a change commits to, refused where it is built if negative or past `MAX_CHANGE_AMOUNT`, as no contract could pay it. */
export const sumChangeAmount = (xs: readonly bigint[], what: string): bigint => {
  const total = sumAmounts(xs);
  if (total < 0n) {
    throw new Error(
      `${what} sums to ${total}, which is negative. A change commitment's amount is the ` +
        "contract's Uint<128> and cannot represent it, so this proposal would be approved and " +
        'then impossible to settle.'
    );
  }
  if (total > MAX_CHANGE_AMOUNT) {
    throw new Error(
      `${what} sums to ${total}, which does not fit the contract's Uint<128>. The largest ` +
        `amount a change can carry is ${MAX_CHANGE_AMOUNT}. A proposal raised above it collects ` +
        'approvals and can never be settled by any payment.'
    );
  }
  return total;
};

/** Subtotals per asset, sorted by token so two runs over the same lines give the same object to seal or digest. */
export function subtotals(lines: readonly { asset: AssetId; amount: bigint }[]): Record<AssetId, bigint> {
  const out: Record<AssetId, bigint> = {};
  for (const code of [...new Set(lines.map((l) => l.asset))].sort()) {
    out[code] = sumAmounts(lines.filter((l) => l.asset === code).map((l) => l.amount));
  }
  return out;
}
