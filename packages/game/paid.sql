-- Optional fresh catalog only. Never install in QA.
BEGIN;
DO $$
BEGIN
  IF current_schema IS NULL OR current_schema !~ '^game_(?!qa_)[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'Dedicated game schema required';
  END IF;
END $$;
CREATE TABLE paid_reversals (id text PRIMARY KEY);
CREATE TABLE paid_orders (
  id text PRIMARY KEY, uid text NOT NULL REFERENCES players(uid), sku text NOT NULL,
  bought bigint NOT NULL, expires bigint NOT NULL, revoked boolean NOT NULL,
  policy text NOT NULL, granted text NOT NULL DEFAULT '{}', days int NOT NULL DEFAULT 0
);
CREATE INDEX paid_player ON paid_orders(uid,sku,bought);
CREATE TABLE paid_levels (uid text PRIMARY KEY REFERENCES players(uid), level integer NOT NULL CHECK(level>0));
REVOKE ALL ON paid_reversals,paid_orders,paid_levels FROM PUBLIC;
ALTER TABLE paid_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE paid_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE paid_levels ENABLE ROW LEVEL SECURITY;
COMMIT;
