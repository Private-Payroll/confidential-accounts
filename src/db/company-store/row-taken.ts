/** The refusal of a write another unique rule of its table holds the place of, kept apart from the database client. */
type TakenRule = 'proposals_one_live_per_change' | 'users_wallet_key_key' | 'company_labels_pkey';

const TAKEN: Readonly<Record<TakenRule, string>> = {
  proposals_one_live_per_change: 'another live proposal of this company carries the same change',
  users_wallet_key_key: "this wallet key is already another person's",
  company_labels_pkey: "this company label is already another company's"
};

const isTakenRule = (rule: string): rule is TakenRule => Object.hasOwn(TAKEN, rule);

/** A write refused by another unique rule of its table, naming what already holds the place. */
export class RowTaken extends Error {
  constructor(
    readonly table: string,
    readonly rule: string
  ) {
    super(`${isTakenRule(rule) ? TAKEN[rule] : `the ${table} rule ${rule} refuses this row`}, so nothing was written.`);
    this.name = 'RowTaken';
  }

  /** Whether `rule` is the unique rule that refused this row. */
  is(rule: TakenRule): boolean {
    return this.rule === rule;
  }
}

/** The refusal of a company label another company holds, where the label's write answers without an error. */
export const labelTaken = (): RowTaken => new RowTaken('company_labels', 'company_labels_pkey');
