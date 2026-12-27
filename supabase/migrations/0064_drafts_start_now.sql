-- First emails and the site's own pages were held unwritten for want of a permission to send or publish (D-107), and
-- each is next looked at hours from now. They are looked at within minutes instead, after the first email to past
-- customers, which is raised at its own source's next read. Nothing here sends or allows anything.
update ov.opportunities
   set next_check_at = ov.now() + interval '10 minutes'
 where state = 'scored' and next_check_at > ov.now() + interval '10 minutes'
   and (work_kind = 'cold_outreach' or family = '07-free-tools')
   and decision->>'reason' like 'not ready: no granted channel%';
