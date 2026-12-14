-- Fresh database only. Run as the owner in a dedicated private game schema.
BEGIN;
DO $$
BEGIN
  IF current_schema IS NULL OR current_schema NOT LIKE 'game\_%' THEN
    RAISE EXCEPTION 'Select a dedicated private game_ schema before provisioning';
  END IF;
END $$;
CREATE TABLE players (
  uid text PRIMARY KEY, customer text UNIQUE NOT NULL,
  revision integer NOT NULL DEFAULT 0, snapshot text NOT NULL DEFAULT 'null'
);
CREATE TABLE ledger (
  id text PRIMARY KEY, uid text NOT NULL REFERENCES players(uid),
  product text NOT NULL, diamonds integer NOT NULL, energy integer NOT NULL,
  created bigint NOT NULL DEFAULT extract(epoch FROM now())::bigint
);
CREATE INDEX ledger_player ON ledger(uid);
CREATE TABLE economy_events (
  id text PRIMARY KEY, uid text NOT NULL REFERENCES players(uid),
  version integer NOT NULL, product text NOT NULL, state text NOT NULL,
  created bigint NOT NULL, UNIQUE(uid, version)
);
CREATE TABLE game_orders (
  id text PRIMARY KEY, uid text REFERENCES players(uid), product text, rewards text,
  reversed boolean NOT NULL DEFAULT false,
  CHECK (reversed OR (uid IS NOT NULL AND product IS NOT NULL AND rewards IS NOT NULL))
);
CREATE TABLE reward_mail (
  id text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{8,80}$'),
  uid text NOT NULL REFERENCES players(uid), title text NOT NULL,
  rewards text NOT NULL, expires bigint NOT NULL
);
CREATE INDEX reward_inbox ON reward_mail(uid,expires);
REVOKE ALL ON players, ledger, economy_events, game_orders, reward_mail FROM PUBLIC;
ALTER TABLE players ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE economy_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE game_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE reward_mail ENABLE ROW LEVEL SECURITY;
COMMIT;
