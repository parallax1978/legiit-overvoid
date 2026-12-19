-- A proposal version records the values a person had stated when it was built (OD-27, plan section 4 "Any edit makes
-- a new version and voids the approval"). Dispatch compares them with the proposal's current values, so a launch whose
-- proposal was edited after approval never goes out on the old terms while the new version is being built.
alter table ov.paid_proposal_versions add column built_from jsonb;
update ov.paid_proposal_versions v set built_from = p.requested from ov.paid_proposals p where p.id = v.proposal_id;
