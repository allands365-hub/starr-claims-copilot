-- Hindi pages the fallback could not take are re-read by Gemini later; count those waits apart from error retries.
alter table jobs add column defers int not null default 0;
