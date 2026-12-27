-- Forum posting on (the owner's own instruction, 2026-12-27: "Forum posting on"; D-112).
-- He was told that the change would be made directly in the live database, because the development session cannot sign
-- in as him, and chose it. It adds two operations to the Legiit forum account's permission, starting a topic and
-- replying in one, and keeps everything else that permission holds. The audit record says how it was made.
-- No other account, permission, review or approval is touched. A database without that account is left as it is.
do $ov_forum$
declare
  g ov.grants%rowtype;
  v_new uuid;
  v_ops text[];
begin
  select * into g from ov.grants where account_id = 'discourse:legiit' and revoked_at is null for update;
  if not found or g.operations @> array['discourse.topics.create', 'discourse.posts.reply'] then
    return;
  end if;
  select array_agg(distinct x order by x) into v_ops from unnest(g.operations || array['discourse.topics.create', 'discourse.posts.reply']) x;
  update ov.grants set revoked_at = ov.now() where id = g.id;
  insert into ov.grants (account_id, identity, operations, audiences, domains, exclusions, brand_rules, limits, granted_by, expires_at)
  values (g.account_id, g.identity, v_ops, g.audiences, g.domains, g.exclusions, g.brand_rules, g.limits, g.granted_by, g.expires_at)
  returning id into v_new;
  insert into ov.audit_log (actor, action, subject, detail)
  values ('development-session', 'grant.set', g.account_id, jsonb_build_object('operations', to_jsonb(v_ops), 'before', to_jsonb(g.operations), 'via', 'migration 0066, on the owner''s instruction of 2026-12-27: "Forum posting on"'));
  insert into ov.jobs (key, class, payload, due_at)
  values ('health_probe:grant:' || v_new::text, 'health_probe', jsonb_build_object('grantId', v_new, 'accountId', g.account_id), ov.now())
  on conflict (key) do nothing;
end $ov_forum$;
