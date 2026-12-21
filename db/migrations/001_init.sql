-- Starr claims copilot: initial schema. Every money value is whole rupees (bigint).

create table claims (
  claim_id      text primary key,
  created_at    timestamptz not null default now()
);

create table runs (
  run_id           uuid primary key,
  claim_id         text not null references claims(claim_id),
  source           text not null check (source in ('eval','internal_eval','officer','seed')),
  policy_number    text not null,
  network          boolean not null default false,
  status           text not null default 'queued' check (status in ('queued','processing','ready','failed')),
  progress         int not null default 0,
  total_steps      int not null,
  result           jsonb,
  error            text,
  missing          text[] not null default '{}',
  rules_version    text,
  decision_version int not null default 1,
  received_at      timestamptz not null default now(),
  ready_at         timestamptz,
  decided_at       timestamptz,
  pushed_at        timestamptz
);
create index runs_claim_idx on runs(claim_id);
create index runs_status_idx on runs(status, received_at);

create table files (
  file_id      uuid primary key,
  run_id       uuid not null references runs(run_id),
  name         text not null,
  url          text,
  storage_path text,
  mime         text,
  sha256       text,
  pages        int,
  error        text
);
create index files_run_idx on files(run_id);

create table pages (
  run_id      uuid not null references runs(run_id),
  file_id     uuid not null references files(file_id),
  page        int not null,
  page_sha    text not null,
  page_type   text,
  subtype     text,
  language    text,
  handwritten boolean,
  status      text not null default 'read' check (status in ('read','unreadable','deferred_hindi')),
  read        jsonb,
  primary key (file_id, page)
);
create index pages_sha_idx on pages(page_sha);

-- Per-run outputs of each pipeline step (one row per run, one column per step output).
create table claim_state (
  run_id        uuid primary key references runs(run_id),
  fields        jsonb,
  bills         jsonb,
  lines         jsonb,
  policy        jsonb,
  categorised   jsonb,
  diagnosis_map jsonb,
  adjudication  jsonb,
  fraud         jsonb,
  decision      text,
  reasons       jsonb
);

create table jobs (
  run_id       uuid not null references runs(run_id),
  step         text not null,
  seq          int not null,
  attempts     int not null default 0,
  next_run_at  timestamptz not null default now(),
  locked_until timestamptz,
  last_error   text,
  started_at   timestamptz,
  done_at      timestamptz,
  primary key (run_id, step)
);
create index jobs_due_idx on jobs(next_run_at) where done_at is null;

create table officers (
  officer_id    text primary key,
  display_name  text not null,
  password_hash text not null
);

create table officer_actions (
  id          bigserial primary key,
  run_id      uuid not null references runs(run_id),
  officer_id  text not null references officers(officer_id),
  kind        text not null check (kind in ('approve','override')),
  decision    text not null,
  payable     bigint not null,
  reason      text,
  at          timestamptz not null default now()
);

-- Single shared SOAP session (the core allows 5 minutes or 25 calls per session).
create table core_sessions (
  id          int primary key default 1 check (id = 1),
  token       text not null,
  created_at  timestamptz not null,
  calls       int not null default 0
);

create table core_submissions (
  request_id       text primary key,
  run_id           uuid not null references runs(run_id),
  decision_version int not null,
  decision         text not null,
  payable          bigint not null,
  reference_number text,
  core_status      text,
  reconciled_at    timestamptz,
  reconcile_ok     boolean,
  reconcile_note   text,
  at               timestamptz not null default now()
);

-- Append-only audit trail of every automated and human decision.
create table audit_events (
  id            bigserial primary key,
  at            timestamptz not null default now(),
  actor         text not null,
  claim_id      text,
  run_id        uuid,
  event         text not null,
  before        jsonb,
  after         jsonb,
  reason        text,
  rules_version text,
  model         text
);
create index audit_run_idx on audit_events(run_id, at);

create table llm_calls (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  run_id      uuid,
  purpose     text not null,
  provider    text not null,
  model       text not null,
  in_tokens   int not null,
  out_tokens  int not null,
  ms          int not null,
  cached      boolean not null,
  cost_usd    numeric(12,6) not null default 0
);
create index llm_calls_run_idx on llm_calls(run_id);

create table llm_cache (
  key         text primary key,
  value       jsonb not null,
  at          timestamptz not null default now()
);
