-- Questions about the products and requests for figures that the marketing lead addressed to the owner are work for
-- staff: they go to the marketers. The owner keeps what is his alone (a permission, a purchase, a decision, his own
-- word). The engine applies the same rule to new tasks (departmentFor in src/engine/pipeline/strategy-apply.ts); this
-- moves the tasks written before it. A task somebody already holds is left where it is. Running it again changes nothing.
update ov.team_tasks
   set department = 'marketer', updated_at = now()
 where department = 'owner'
   and state = 'open'
   and assignee is null and assignee_user is null
   and source->>'kind' in ('strategy', 'campaign')
   and btrim(coalesce(body->>'problem', title)) ~* '^(an answer|answers?\M|(more )?(verified )?facts?\M|(before publication, )?confirm (whether|if)\M|(share|provide|supply|send)\M.{0,80}\m(figures?|numbers?|data|counts?|statistics|stats|results|facts?|lists?|exports?|reports?|starts|sign-?ups|metrics)\M)'
   and coalesce(body->>'problem', title) !~* '\m(allow|permi|authori[sz]|grant|approv|sign[- ]in|log[- ]in|purchas|budget|contract|deci[ds]|personal|yourself)'
   and coalesce(body->>'problem', title) !~* '\m(pay|pays|paying|payments?|paid|buy|buys|buying|your own|in person|on camera)\M';
