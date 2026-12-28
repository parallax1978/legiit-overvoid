-- The agents asked the owner for Search Console access that was already there: their tool named the read wrongly. The
-- tool is corrected, so the request is closed.
update ov.agent_asks set closed_at = ov.now(), updated_at = ov.now() where closed_at is null and what ilike '%Google Search Console%';
