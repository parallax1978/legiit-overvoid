-- The public site serves the pictures of live pages the agents built; it may read their records and nothing else of theirs.
grant select on ov.agent_images to ov_ingest;
drop policy if exists ingest_read on ov.agent_images;
create policy ingest_read on ov.agent_images for select to ov_ingest using (true);
