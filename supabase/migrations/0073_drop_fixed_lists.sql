-- The fixed lists of searches and of other people's audiences (0069) are gone: the agents find both themselves (order
-- of 28 December 2026, point 4). They held no contact history: who was contacted and who opted out stays in
-- ov.work_orders, ov.actions and ov_contacts.
drop table if exists ov.buyer_searches;
drop table if exists ov.site_audiences;
