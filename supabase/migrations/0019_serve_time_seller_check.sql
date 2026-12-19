-- The seller rule at serve time (OD-10: final destinations, including redirects): before Overvoid's marketing host or
-- its short links follow a call to action or redirect, the request handler (role ov_ingest) reads what the directory's
-- last render recorded for that destination (its class, final URL and redirect chain). A destination that renders as,
-- or redirects to, seller sign-up is never followed, whatever was stored when the link was made. Read-only, these
-- columns only.
grant select (url, destination_class, final_url, redirect_chain) on ov.destinations to ov_ingest;
create policy ingest_read on ov.destinations for select to ov_ingest using (true);
