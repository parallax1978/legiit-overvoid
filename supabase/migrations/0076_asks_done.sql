-- Two requests the agents can now settle themselves: they can ask the AI assistants through the AI account that is
-- already there, and have any Legiit page opened and checked before linking it.
update ov.agent_asks set closed_at = ov.now(), updated_at = ov.now()
 where closed_at is null and (what ilike 'API keys to record what ChatGPT%' or what ilike 'Add the free website analyzer%');
