CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE IF NOT EXISTS users(
  id serial PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'candidate' CHECK (role IN ('admin','candidate')));
CREATE TABLE IF NOT EXISTS sessions(
  token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS resets(
  token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts(email text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS slots(
  id serial PRIMARY KEY, interviewer text NOT NULL,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL, cancelled boolean NOT NULL DEFAULT false,
  CHECK (ends_at > starts_at),
  EXCLUDE USING gist (interviewer WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (NOT cancelled));
CREATE TABLE IF NOT EXISTS bookings(
  id serial PRIMARY KEY, slot_id int NOT NULL REFERENCES slots, candidate_id int NOT NULL REFERENCES users,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','done')));
CREATE UNIQUE INDEX IF NOT EXISTS one_per_slot ON bookings(slot_id) WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS one_per_candidate ON bookings(candidate_id) WHERE status='active';
CREATE TABLE IF NOT EXISTS waitlist(id serial PRIMARY KEY, candidate_id int UNIQUE NOT NULL REFERENCES users);
CREATE TABLE IF NOT EXISTS slot_events(
  id serial PRIMARY KEY, slot_id int NOT NULL REFERENCES slots, processed_at timestamptz);
