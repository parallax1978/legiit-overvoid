-- A page found for a reader is read by one run at a time. Reading takes a moment (the page is fetched outside any
-- transaction), and two runs of the same reader can be under way at once: its scheduled run and a run that works
-- through the pages found earlier. Each run now takes the pages it is about to read until its own lease ends, in the
-- statement that chooses them, so a second run chooses others. A page that was read, or that could not be loaded, is
-- given back at once; one whose run died is free again when that run's lease has passed.
alter table ov.found_pages add column claimed_until timestamptz;
