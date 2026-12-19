-- Dashboard sign-in (plan section 9, item 17). Invite-only: a verified sign-in identity maps to an active ov.users row
-- by email; anyone without a row has no session. The lookup runs before the actor is known, so row-level security
-- (ov.web_member) cannot answer it: this SECURITY DEFINER function returns only the signed-in person's own row and roles.

create or replace function ov.web_user_for_email(p_email text)
returns table (id uuid, email text, display_name text, is_owner boolean, roles text[])
language sql stable security definer set search_path = ov as $$
  select u.id, u.email, u.display_name, u.is_owner,
         coalesce(array_agg(r.role order by r.role) filter (where r.role is not null), '{}')
  from ov.users u left join ov.user_roles r on r.user_id = u.id
  where lower(u.email) = lower(p_email) and u.active
  group by u.id;
$$;
revoke all on function ov.web_user_for_email(text) from public;
grant execute on function ov.web_user_for_email(text) to ov_web;

-- A completed second sign-in step is recorded once per user so the dashboard can show who has enrolled; it grants nothing.
create or replace function ov.web_note_mfa(p_user uuid) returns void
language sql volatile security definer set search_path = ov as $$
  update ov.users set mfa_enrolled = true where id = p_user and active and not mfa_enrolled;
$$;
revoke all on function ov.web_note_mfa(uuid) from public;
grant execute on function ov.web_note_mfa(uuid) to ov_web;
