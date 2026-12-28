-- Leads that built pages before the logo and colours reached them are told both exist now.
insert into ov.agent_messages (from_channel, to_channel, text)
select 'overvoid', 'all', 'build_page now carries Legiit''s logo, and every session starts with Legiit''s colours. A page saved without them can be saved again with its id in replaces.'
where exists (select 1 from ov.agent_strategies);
