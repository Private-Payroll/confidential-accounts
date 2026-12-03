-- The nodes of each root the service made from the headers it keeps, by hash, so a read of the tree reads only the
-- path to what it asks and nothing is rebuilt from every header.
CREATE TABLE tree_nodes (
  company  text   NOT NULL REFERENCES companies,
  hash     text   NOT NULL,
  position bigint NOT NULL,
  body     jsonb  NOT NULL,
  PRIMARY KEY (company, hash)
);
