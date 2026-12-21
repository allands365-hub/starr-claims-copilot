-- The worker holding a step's lease; only it may finish, retry or fail that step.
alter table jobs add column lease_token uuid;
