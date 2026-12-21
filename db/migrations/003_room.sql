-- Room type and rate from the bill header (decides which room-rent cap applies).
alter table claim_state add column room jsonb;
