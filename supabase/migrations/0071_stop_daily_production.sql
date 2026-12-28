-- The owner, 28 December 2026: "Stop the old daily production now." The daily numbers end; drafts that are finished stay.
update ov.operating_choices set superseded_at = ov.now() where key = 'output.daily_min' and superseded_at is null;
update ov.big_campaigns set state = 'passed' where state in ('proposed', 'chosen');
update ov.jobs set state = 'cancelled', updated_at = ov.now()
  where state in ('queued', 'deferred') and (class in ('campaign_ideas', 'market_study') or (class = 'select' and (key like 'select:day:%' or key like 'select:daily:%')));
