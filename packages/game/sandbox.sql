-- Install after postgres.sql in a separate, disposable QA database.
BEGIN;
DO $$
BEGIN
  IF current_schema IS NULL OR current_schema !~ '^game_qa_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'A dedicated game_qa_ schema is required';
  END IF;
END $$;
CREATE TABLE sandbox_orders (
  id text PRIMARY KEY, uid text NOT NULL REFERENCES players(uid), sku text NOT NULL,
  bought bigint NOT NULL, expires bigint NOT NULL, revoked boolean NOT NULL,
  policy text NOT NULL, granted text NOT NULL DEFAULT '{}', days int NOT NULL DEFAULT 0
);
CREATE INDEX sandbox_player ON sandbox_orders(uid,sku,bought);
CREATE TABLE sandbox_levels (uid text PRIMARY KEY REFERENCES players(uid), level integer NOT NULL CHECK(level>0));
COMMIT;
