import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const schema = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,               -- sha256 do token do cookie
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  profile_id TEXT,                   -- sessão da Angel's Area (perfil verificado)
  admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Um perfil só entra nos duelos quando: status='approved' AND adult=1 AND terms_version = versão atual
-- AND photo_id IS NOT NULL. Ver ELIGIBLE em src/profiles.js.
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  instagram TEXT NOT NULL COLLATE NOCASE,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  phone TEXT,
  phone_verified INTEGER NOT NULL DEFAULT 0,
  cpf_hmac TEXT,
  cpf_name TEXT,
  birth_date TEXT,
  adult INTEGER NOT NULL DEFAULT 0,
  cpf_tries INTEGER NOT NULL DEFAULT 3,
  privacy_accepted_at INTEGER,
  terms_version TEXT,
  terms_accepted_at INTEGER,
  status TEXT NOT NULL DEFAULT 'draft',  -- draft | review | approved | rejected | withdrawn | minor
  step TEXT NOT NULL DEFAULT 'email-codigo',
  photo_id TEXT,
  pending_photo_id TEXT,
  rating REAL NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  boost_remaining INTEGER NOT NULL DEFAULT 0,
  is_seed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  withdrawn_at INTEGER,
  UNIQUE (state, instagram)
);
CREATE INDEX IF NOT EXISTS profiles_state_status ON profiles(state, status);

CREATE TABLE IF NOT EXISTS terms_acceptances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  ip_hash TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  profile_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,             -- email | phone | login
  target TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS duels (
  token TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  visitor TEXT NOT NULL,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  winner TEXT,
  created_at INTEGER NOT NULL,
  voted_at INTEGER
);
CREATE INDEX IF NOT EXISTS duels_visitor ON duels(visitor, created_at);

CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  visitor TEXT NOT NULL,
  account_id TEXT,
  winner TEXT NOT NULL,
  loser TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS votes_state_time ON votes(state, created_at);
CREATE INDEX IF NOT EXISTS votes_visitor_time ON votes(visitor, created_at);
CREATE INDEX IF NOT EXISTS votes_loser ON votes(loser);

CREATE TABLE IF NOT EXISTS final_tokens (
  token TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  day TEXT NOT NULL,
  phase TEXT NOT NULL,               -- top10 | top20
  visitor TEXT NOT NULL,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  streak INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS final_votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  day TEXT NOT NULL,
  phase TEXT NOT NULL,
  visitor TEXT NOT NULL,
  winner TEXT NOT NULL,
  loser TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS final_votes_day ON final_votes(state, day, phase);

CREATE TABLE IF NOT EXISTS daily_results (
  state TEXT NOT NULL,
  day TEXT NOT NULL,
  champion_id TEXT,
  champion_wins INTEGER,
  prize_winner_id TEXT,
  prize_wins INTEGER,
  prize_cents INTEGER,
  prize_paid INTEGER NOT NULL DEFAULT 0,
  settled_at INTEGER NOT NULL,
  PRIMARY KEY (state, day)
);

CREATE TABLE IF NOT EXISTS reactions (
  state TEXT NOT NULL,
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (state, day, visitor)
);

CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  tier TEXT NOT NULL,                -- top25 | lifetime | boost
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | refunded | failed
  provider TEXT NOT NULL,
  provider_ref TEXT,
  target_profile_id TEXT,
  campaign TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS purchases_account ON purchases(account_id, state, status);

CREATE TABLE IF NOT EXISTS nominations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  instagram TEXT NOT NULL,
  visitor TEXT NOT NULL,
  account_id TEXT,
  status TEXT NOT NULL DEFAULT 'new', -- new | invited | dismissed | joined
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS removal_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  subject TEXT NOT NULL,
  contact TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'new', -- new | done | dismissed
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
`

export function openDatabase(file) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.exec(schema)
  db.tx = fn => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return db
}
