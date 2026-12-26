/** The refusals a sealed store throws by name: a read asked to file, a record withheld, a version not believed. */
/** A version a store that only reads was asked to file. Nothing was sent. */
export class ReadFilesNothing extends Error {
  constructor(
    readonly record: string,
    readonly version: number
  ) {
    super(
      `version ${version} of this vault's ${record} was not filed: a read files nothing, and nothing was sent. ` +
        "A seat action in a signer's wallet files it."
    );
    this.name = 'ReadFilesNothing';
  }
}

/** A record the company's records name and the service did not give at all, by name, with the reason. Nothing is built as if it were absent. */
export class RecordWithheld extends Error {
  constructor(
    readonly record: string,
    readonly why: string
  ) {
    super(
      `this ${record} was not given, and it is not read as absent, because ${why}. Nothing is built on it. ` +
        'That is not a record holding nothing.'
    );
    this.name = 'RecordWithheld';
  }
}

/** A version this device does not believe, by name, with the reason. Nothing is built on it. */
export class FilingNotBelieved extends Error {
  constructor(
    readonly record: string,
    readonly version: number,
    readonly why: string,
    /** The code of the reason (`FilingRefusal`), `other` where none is named. */
    readonly code = 'other'
  ) {
    super(
      `version ${version} of this ${record} is not believed, because ${why}. Nothing is built on it. ` +
        'That is not a record holding nothing.'
    );
    this.name = 'FilingNotBelieved';
  }
}
