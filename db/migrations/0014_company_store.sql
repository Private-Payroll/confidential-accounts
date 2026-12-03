-- Every company fact the service keeps: a head row per company whose `position` orders its writes, `company` first
-- in every key, a `version` on every overwritten row, the global lookups unique on their key, and the person scope.

CREATE TABLE companies (
  company    text        PRIMARY KEY CHECK (company ~ '^[A-Za-z0-9_-]{1,64}$'),
  position   bigint      NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The account, split by who writes it. Each part is one row per company: the
-- fields of the account that part holds, as the service gives them.
CREATE TABLE company_members (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'array')
);
CREATE INDEX company_members_by_person ON company_members USING gin (body jsonb_path_ops);

CREATE TABLE company_pending_signers (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'array')
);
CREATE INDEX company_pending_signers_by_person ON company_pending_signers USING gin (body jsonb_path_ops);

CREATE TABLE company_readers (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  sequence integer,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'object')
);

CREATE TABLE company_deploy (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'object')
);

CREATE TABLE company_keys (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'object')
);

CREATE TABLE company_profile (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL CHECK (jsonb_typeof(body) = 'object')
);

-- Proposals and runs: the columns a guard reads and the service's own fields beside the signed filing.
-- `born` is the first write's position. A bare id stays unique until every route names the company.
CREATE TABLE proposals (
  company  text    NOT NULL REFERENCES companies,
  id       text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  born     bigint  NOT NULL,
  status   text    NOT NULL,
  digest   text    NOT NULL,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, id)
);
CREATE UNIQUE INDEX proposals_one_per_id ON proposals (id);
-- Two filings of one change cannot both be live.
CREATE UNIQUE INDEX proposals_one_live_per_change ON proposals (company, lower(digest))
  WHERE status IN ('open', 'approved');

CREATE TABLE runs (
  company  text    NOT NULL REFERENCES companies,
  id       text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  born     bigint  NOT NULL,
  period   text    NOT NULL,
  status   text    NOT NULL,
  proposal_ids   text[]  NOT NULL,
  filing_version integer NOT NULL CHECK (filing_version >= 1),
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, id)
);
CREATE UNIQUE INDEX runs_one_per_id ON runs (id);
CREATE INDEX runs_by_period ON runs (company, period);

-- Each version of a proposal's or a run's signed filing, as it was sent: filed once, never changed or removed.
CREATE TABLE proposal_filings (
  company  text    NOT NULL REFERENCES companies,
  id       text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     text    NOT NULL,
  PRIMARY KEY (company, id, version)
);

CREATE TABLE run_filings (
  company  text    NOT NULL REFERENCES companies,
  id       text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     text    NOT NULL,
  PRIMARY KEY (company, id, version)
);

CREATE OR REPLACE FUNCTION filings_are_kept() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a filed version of a proposal or a run is never changed or removed'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE OR REPLACE TRIGGER proposal_filings_no_update_or_delete
  BEFORE UPDATE OR DELETE ON proposal_filings
  FOR EACH ROW EXECUTE FUNCTION filings_are_kept();

CREATE OR REPLACE TRIGGER run_filings_no_update_or_delete
  BEFORE UPDATE OR DELETE ON run_filings
  FOR EACH ROW EXECUTE FUNCTION filings_are_kept();

CREATE TABLE invites (
  company    text    NOT NULL REFERENCES companies,
  token      text    NOT NULL CHECK (token ~ '^[0-9a-f]{64}$'),
  version    integer NOT NULL CHECK (version >= 1),
  position   bigint  NOT NULL,
  born       bigint  NOT NULL,
  subject_id text,
  body       jsonb   NOT NULL,
  PRIMARY KEY (company, token)
);
CREATE INDEX invites_by_subject ON invites (company, subject_id);

CREATE TABLE company_vaults (
  company     text    NOT NULL REFERENCES companies,
  vault       text    NOT NULL CHECK (vault = lower(vault)),
  version     integer NOT NULL CHECK (version >= 1),
  position    bigint  NOT NULL,
  deployed_at text    NOT NULL,
  body        jsonb   NOT NULL,
  PRIMARY KEY (company, vault)
);

CREATE TABLE account_deploys (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  address  text    NOT NULL CHECK (address = lower(address)),
  body     jsonb   NOT NULL
);

CREATE TABLE account_openings (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL
);

CREATE TABLE vault_key_index (
  company  text    PRIMARY KEY REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL
);

CREATE TABLE vault_keys_offers (
  company  text    NOT NULL REFERENCES companies,
  offer    text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  born     bigint  NOT NULL,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, offer)
);

-- Append-only logs: a row is filed once and never changed, so the version is
-- the filing's own.
CREATE TABLE directories (
  company  text    NOT NULL REFERENCES companies,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, version)
);

CREATE TABLE committee_signatures (
  company  text    NOT NULL REFERENCES companies,
  address  text    NOT NULL CHECK (address = lower(address)),
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  born     bigint  NOT NULL,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, address)
);

CREATE TABLE super_admin_changes (
  company  text    NOT NULL REFERENCES companies,
  chain_id text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  born     bigint  NOT NULL,
  withdrawn boolean NOT NULL DEFAULT false,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, chain_id)
);

-- The manifest, the company's one ordered log of record versions, and the tree headers that anchor it, each read
-- by an indexed question. `ordinal` is the order rows were filed; `tree_key` is a record's place in the tree.
CREATE TABLE manifest_entries (
  company    text    NOT NULL REFERENCES companies,
  ordinal    bigint  GENERATED ALWAYS AS IDENTITY,
  record_key text    NOT NULL,
  version    integer NOT NULL CHECK (version >= 1),
  digest     text    NOT NULL,
  entry_id   text    NOT NULL,
  tree_key   text    NOT NULL,
  position   bigint  NOT NULL,
  body       jsonb   NOT NULL,
  PRIMARY KEY (company, ordinal),
  UNIQUE (company, record_key, version),
  UNIQUE (company, entry_id)
);
CREATE INDEX manifest_entries_by_digest ON manifest_entries (company, record_key, digest);
CREATE INDEX manifest_entries_by_tree_key ON manifest_entries (company, tree_key, version);

CREATE TABLE tree_headers (
  company  text    NOT NULL REFERENCES companies,
  ordinal  bigint  GENERATED ALWAYS AS IDENTITY,
  seq      integer NOT NULL CHECK (seq >= 0),
  root     text    NOT NULL,
  raced    boolean NOT NULL,
  position bigint  NOT NULL,
  body     jsonb   NOT NULL,
  PRIMARY KEY (company, ordinal)
);
CREATE INDEX tree_headers_by_seq ON tree_headers (company, seq);
CREATE INDEX tree_headers_by_root ON tree_headers (company, root, ordinal);
CREATE INDEX tree_headers_raced ON tree_headers (company, seq) WHERE raced;

-- Each leaf a filed header names, by its hash, and each change it makes, by the batch that made it.
CREATE TABLE tree_leaves (
  company  text   NOT NULL REFERENCES companies,
  hash     text   NOT NULL,
  tree_key text   NOT NULL,
  position bigint NOT NULL,
  body     jsonb  NOT NULL,
  PRIMARY KEY (company, hash)
);
CREATE INDEX tree_leaves_by_key ON tree_leaves (company, tree_key);

CREATE TABLE tree_changes (
  company  text    NOT NULL REFERENCES companies,
  ordinal  bigint  GENERATED ALWAYS AS IDENTITY,
  seq      integer NOT NULL CHECK (seq >= 0),
  tree_key text    NOT NULL,
  store    text    NOT NULL,
  version  integer NOT NULL CHECK (version >= 1),
  position bigint  NOT NULL,
  PRIMARY KEY (company, ordinal)
);
CREATE INDEX tree_changes_by_seq ON tree_changes (company, seq);
CREATE INDEX tree_changes_by_key ON tree_changes (company, tree_key, version);
CREATE INDEX tree_changes_of_the_directory ON tree_changes (company, version) WHERE store = 'directory';

-- A send in progress, so a second send of the same thing waits; one older than the chain write's overdue bound lapses.
CREATE TABLE company_claims (
  company    text        NOT NULL REFERENCES companies,
  key        text        NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  position   bigint      NOT NULL,
  PRIMARY KEY (company, key)
);

-- The global lookups.
CREATE TABLE company_addresses (
  address text PRIMARY KEY CHECK (address = lower(address)),
  company text NOT NULL REFERENCES companies,
  kind    text NOT NULL CHECK (kind IN ('account', 'vault'))
);
CREATE INDEX company_addresses_of ON company_addresses (company);

CREATE TABLE company_labels (
  label   text PRIMARY KEY CHECK (label = lower(label)),
  company text NOT NULL UNIQUE REFERENCES companies
);

CREATE TABLE invitation_tokens (
  token   text PRIMARY KEY CHECK (token ~ '^[0-9a-f]{64}$'),
  company text NOT NULL REFERENCES companies
);

-- The person scope: a person's own sealed key bundle.
CREATE TABLE users (
  id         text    PRIMARY KEY,
  version    integer NOT NULL CHECK (version >= 1),
  wallet_key text    UNIQUE,
  body       jsonb   NOT NULL
);

-- Which wirings have written to this store: one row beside the network it holds, written only by that module.
CREATE TABLE store_written_by (
  one_row boolean PRIMARY KEY DEFAULT true CHECK (one_row),
  wirings text[]  NOT NULL DEFAULT '{}'
);
