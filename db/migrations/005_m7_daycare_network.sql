-- M7 (policy year 2027): day-care claims and the non-network co-pay.
-- Network status may be unknown for an officer upload until the hospital is recognised or an officer sets it.
alter table runs alter column network drop not null;
alter table claim_state add column claim_type text;
alter table claim_state add column day_care_noted boolean;

-- What we know about each hospital's network status, learned from claims (the hook sends it) and from officers.
create table hospital_network (
  hospital_key text primary key,
  hospital     text not null,
  network      boolean not null,
  source       text not null check (source in ('claim', 'officer')),
  updated_at   timestamptz not null default now()
);
