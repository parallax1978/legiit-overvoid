-- D-118 to D-120 (2026-12-28).
-- 1. Each message from outside keeps its own address, so an answer to it can be judged beside the original.
alter table ov.inbound_messages add column url text;

-- 2. A person can go after something Overvoid found, or drop it, from the Opportunities page.
grant update (state, decision, meta, next_check_at, updated_at) on ov.opportunities to ov_web;

-- 3. X posts that were read as messages to Legiit or as buyers, and were neither. What they opened is closed and what
--    was planned from them alone is retired. Nothing written, sent, permitted or decided is touched, and every message
--    and finding is kept with its reason. An install that never held them is left as it is.
do $ov_x$
declare
  v_talk uuid[];
  v_find uuid[];
begin
  select coalesce(array_agg(distinct m.conversation_id), '{}') into v_talk
    from ov.inbound_messages m join ov.conversations c on c.id = m.conversation_id
   where c.channel = 'x' and m.external_id ~ '(2135795124592406597|2136827551331086706|2136827709334687871|2137168504004481408)$'
     and not exists (select 1 from ov.actions a where a.conversation_id = c.id);
  update ov.conversations set state = 'closed' where id = any(v_talk) and state <> 'closed';
  update ov.exceptions set state = 'resolved', resolved_at = ov.now()
   where state = 'open' and (scope in (select 'conversation:' || t.id::text from unnest(v_talk) as t(id))
     or (kind = 'capability' and scope like 'reply:x:%' and cardinality(v_talk) > 0));

  select coalesce(array_agg(f.id), '{}') into v_find from ov.findings f
   where f.url ~ '(x|twitter)\.com/.+/status/(2136202951353848135|2134319083860394403|2136480345155674182|2137055607500796307|2136288981868486722|2137015370191913196|2137030102810853613|2136916738167955729|2136288604309647385|2136645885580710346|2136311820335919108|2136529473721798939|2136576129054253249|2136234535767724083|2136817814602195406|2136504614392643681|2136385184501014655|2136984085348356144)';
  if cardinality(v_find) = 0 then
    return;
  end if;
  -- The counts of repeated requests that rested on them are made again from what stands.
  select v_find || coalesce(array_agg(f.id), '{}') into v_find from ov.findings f
   where f.id in ('c4ed193b-dfc9-4084-8e74-e457409bc4e1', '78cbf287-bbfa-494d-b249-1a90524a0127', '7c7e511f-33f0-4b1b-8339-b9c48acfcb17', '9d6cf9d6-2014-4e19-9840-690e68775873');
  update ov.findings
     set evidence_strength = 0, fresh_until = ov.now(),
         meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('withdrawn', jsonb_build_object('reason', 'the post was an answer to somebody else, an advertisement or a freelancer, not a buyer asking', 'at', ov.now(), 'rule', 'D-118'))
   where id = any(v_find) and not (coalesce(meta, '{}'::jsonb) ? 'withdrawn');
  update ov.opportunities
     set state = 'retired', updated_at = ov.now(), decision = jsonb_build_object('reason', 'its evidence did not stand: the posts it rested on were not from buyers')
   where state in ('detected', 'scored') and finding_ids <> '{}' and finding_ids <@ v_find
     and not exists (select 1 from ov.work_orders w where w.opportunity_id = ov.opportunities.id and w.state not in ('retired', 'blocked'));
end $ov_x$;
