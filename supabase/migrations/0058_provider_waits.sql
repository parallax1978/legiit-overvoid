-- A job that is put off and goes on later asks a model nothing twice (D-095). What a model answered a job is kept
-- until that job ends. A later attempt of the same job that would ask the same role the same question, under the same
-- instructions, tools and checks and at the same level, takes the kept answer instead of paying for it again. The
-- rows of a job go when it ends (src/engine/runner.ts), and with the job itself.
create table ov.job_answers (
  job_id uuid not null references ov.jobs (id) on delete cascade,
  -- sha256 of the role, its version, its instructions, tools and checks, the level of the task and the question.
  key text not null,
  role_id text not null,
  -- The run as the role call returned it: the answer, what the role's own checks found, the model and the
  -- certificate it ran under, and the calls it took.
  run jsonb not null,
  created_at timestamptz not null default ov.now(),
  primary key (job_id, key)
);
alter table ov.job_answers enable row level security;
create policy internal_roles on ov.job_answers to ov_app using (true) with check (true);
grant select, insert, update, delete on ov.job_answers to ov_app;

-- The pieces whose jobs ran out of attempts because the model provider refused the account (no credit left) wait for
-- the provider from now on, like any other work (D-095): the same job is put off with its attempts counted afresh and
-- its piece is queued again. Nothing is created and nothing is written twice: the job goes on with its own piece when
-- the provider answers. (tests/db/provider-wait.test.ts runs the statements between the two marks.)
-- recover:begin
update ov.jobs j
   set state = 'deferred', wake_condition = 'provider', attempts = 0, due_at = ov.now(), updated_at = ov.now(),
       defer_reason = 'the model provider did not answer. It refused the request for this account. That happens when the account has no credit left, or when its key or its access to the model is not accepted. Overvoid tries again by itself'
 where j.class = 'produce' and j.state = 'dead' and j.last_error like '%: provider_refused: %';
update ov.work_orders w
   set state = 'queued', meta = w.meta - 'blocked', updated_at = ov.now()
 where w.state = 'blocked' and w.meta->'blocked'->>'reason' = 'production failed'
   and exists (select 1 from ov.jobs j where j.id = w.producing_job and j.class = 'produce' and j.state = 'deferred' and j.wake_condition = 'provider');
insert into ov.exceptions (kind, scope, summary, tried, if_no_answer, smallest_fix)
select 'capability', 'provider:model',
       'Work that needs a model waits because the model provider did not answer, and it tries again by itself. It refused the request for this account. That happens when the account has no credit left, or when its key or its access to the model is not accepted. The provider''s own words: "AI Gateway requires a positive credit balance for all requests".',
       '[]'::jsonb,
       'What was already written or read for this work is kept, so nothing is paid for twice. Overvoid goes on by itself when the provider answers. Work that needs no model continues.',
       'If the account has no credit left, adding credit is the owner''s decision, made at the provider and never by Overvoid. If its key is no longer accepted, check the provider under Accounts → AI providers and models.'
 where exists (select 1 from ov.jobs where state = 'deferred' and wake_condition = 'provider' and class = 'produce')
   and not exists (select 1 from ov.exceptions where kind = 'capability' and scope = 'provider:model' and state = 'open');
-- recover:end

-- Model tests no longer start by themselves (owner instruction, 2026-12-26: "Stop consuming AI credits on automated
-- model qualification, repeated evaluations"). Over 25 and 26 December about $10 of $17 of AI credit went to tests.
-- Every pass already recorded stays valid and keeps doing its work. A test runs when the owner starts one (Accounts →
-- AI providers and models). On a fresh installation the schedule row is created after this runs and is active:
-- nothing can work there before a first test.
update ov.schedules set active = false where id = 'model_gate';
-- The records that a test waits for credit describe tests that no longer run by themselves.
update ov.exceptions set state = 'resolved', resolved_at = ov.now() where kind = 'model_gate_needs_credit' and state = 'open';
