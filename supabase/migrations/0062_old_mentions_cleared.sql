-- Mentions and replies written before their account was connected are history, not new work (D-102). The first
-- read of X stored 499 of them as if they had just arrived. This removes them and what they opened: the threads
-- that hold nothing else, the notices raised for those threads, and the fee proposals opened from old offers.
-- What arrived after the connection is kept, and so is every do-not-contact entry. Running it again changes nothing.
do $$
declare
  emptied uuid[];
begin
  with gone as (
    delete from ov.inbound_messages m
     using ov.conversations c, ov.accounts a
     where c.id = m.conversation_id and a.id = c.account_id and m.received_at < a.created_at
    returning m.conversation_id
  )
  select coalesce(array_agg(distinct conversation_id), '{}') into emptied from gone;

  -- Only the threads this left empty, with nothing sent or planned in them.
  select coalesce(array_agg(c.id), '{}') into emptied
    from ov.conversations c
   where c.id = any(emptied)
     and not exists (select 1 from ov.inbound_messages m where m.conversation_id = c.id)
     and not exists (select 1 from ov.sequences s where s.conversation_id = c.id)
     and not exists (select 1 from ov.actions x where x.conversation_id = c.id);

  update ov.exceptions
     set state = 'resolved', resolved_at = ov.now()
   where state = 'open' and kind in ('support_routing', 'reply_unclassified')
     and scope in (select 'conversation:' || t.id::text from unnest(emptied) as t(id));

  update ov.paid_proposals
     set state = 'lapsed', state_reason = 'opened from a message written before the account was connected',
         conversation_id = null, updated_at = ov.now()
   where conversation_id = any(emptied) and kind = 'fee' and state in ('draft', 'waiting');

  delete from ov.conversations c
   where c.id = any(emptied)
     and not exists (select 1 from ov.paid_proposals p where p.conversation_id = c.id);
end $$;
