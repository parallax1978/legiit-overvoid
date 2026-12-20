-- A produce job whose attempt failed after claiming its work order (a storage error, a model timeout, a worker that
-- died) leaves the work order in 'producing'. The job's next attempt resumes it: the work order records which job
-- claimed it, and only that job may claim it again. A produce job that runs out of attempts blocks its work order with
-- the reason, so nothing waits in 'producing' with no job behind it; replaying the dead job resumes it.
alter table ov.work_orders add column producing_job uuid references ov.jobs(id);

-- A linked send re-renders its destinations once it is due (the six-hourly sweep keeps the directory fresh between
-- sends; a page can still change between planning and sending). last_checked_at records every attempt to render a
-- destination, whether or not the render returned the page, so dispatch can tell a destination checked for this send
-- from one checked before it.
alter table ov.destinations add column last_checked_at timestamptz;
