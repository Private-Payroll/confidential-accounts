-- Both sealed tables gain their company and the write's position, added while empty because both refuse UPDATE;
-- a table that already holds rows is refused rather than given a guessed company.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM vault_sealed_records) OR EXISTS (SELECT 1 FROM company_sealed_records) THEN
    RAISE EXCEPTION 'this database holds sealed records filed before each one named its company and position, and a filed record can never be changed to name them. Nothing was changed. Those records were written before the one store and are disposable. What resolves it: on the network''s local database, RESET-DATA empties every company table; any other database is emptied by whoever owns it. Then apply the migrations again.'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END
$$;

ALTER TABLE vault_sealed_records
  ADD COLUMN company  text   NOT NULL CHECK (company ~ '^[A-Za-z0-9_-]{1,64}$') REFERENCES companies,
  ADD COLUMN position bigint NOT NULL;
ALTER TABLE vault_sealed_records DROP CONSTRAINT vault_sealed_records_pkey;
ALTER TABLE vault_sealed_records ADD PRIMARY KEY (company, vault_key, record, version);

ALTER TABLE company_sealed_records
  ADD COLUMN position bigint NOT NULL,
  ADD CONSTRAINT company_sealed_records_company_fkey FOREIGN KEY (company) REFERENCES companies;
