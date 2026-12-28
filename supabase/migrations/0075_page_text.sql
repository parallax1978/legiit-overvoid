-- What a Legiit page says, as its last check read it, and the services it lists with their addresses. The agents read
-- prices and delivery times from here instead of guessing or leaving them out.
alter table ov.destinations add column if not exists page_text text;
alter table ov.destinations add column if not exists listed jsonb;
