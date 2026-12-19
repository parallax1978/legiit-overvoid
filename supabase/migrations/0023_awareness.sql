-- Link-free awareness (OD-06, plan section 10). A verified public post of ours that carries no link, and a placement
-- that shows our item without linking to Legiit, are recorded as awareness and never as visits. Relevance is the
-- scored audience relevance of the opportunity the work came from; where none was scored it stays unknown.
alter table ov.awareness alter column relevance drop not null;
alter table ov.awareness add column kind text not null default 'mention' check (kind in ('own_post', 'placement', 'mention'));
alter table ov.awareness add column channel text;
