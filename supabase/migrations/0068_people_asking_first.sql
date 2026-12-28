-- D-121, D-122. What selection now treats differently is looked at again at the next pass, not at each item's next daily check:
-- people asking on X for work Legiit does (answered in person), video clips (which need the video's own file), and
-- videos and posts about nothing Legiit sells (set aside). Only open ideas nobody has worked on change, and only when
-- they are looked at next or whether they are kept. Nothing written, sent, permitted or decided is touched.
update ov.opportunities o
   set state = 'declined', updated_at = ov.now(), decision = jsonb_build_object('reason', 'it is not about anything Legiit sells or its customers do')
 where o.state in ('detected', 'scored') and o.family = '02-research-listening' and coalesce(cardinality(o.products), 0) = 0
   and not (coalesce(o.meta, '{}'::jsonb) ? 'asked')
   and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id);
update ov.opportunities o
   set next_check_at = ov.now(), updated_at = ov.now()
 where o.state = 'scored' and o.next_check_at > ov.now()
   and (o.meta->'clip'->>'videoId' is not null or (o.family = '02-research-listening' and o.meta->>'findingKind' = 'request'));
-- Articles and first emails that found the day full are looked at now, and from then on when a place opens (D-122).
update ov.opportunities o
   set next_check_at = ov.now(), updated_at = ov.now()
 where o.state = 'scored' and o.next_check_at > ov.now() and o.work_kind in ('original', 'cold_outreach') and o.family not in ('02-research-listening', '10-video-podcasts')
   and not exists (select 1 from ov.work_orders w where w.opportunity_id = o.id);
