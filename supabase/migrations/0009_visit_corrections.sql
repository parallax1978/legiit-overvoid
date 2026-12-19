-- Corrected readings reopen a visit's classification (plan section 10: late and corrected data reopen decisions).
-- Aggregate analytics (GA4 engaged counts that settle over days) and sessions read while still in progress
-- (Clicky) are read again; a changed reading updates the stored payload and the classification fields only.
-- An identical replay changes nothing.
grant update (payload, received_at) on ov.events_raw to ov_reconciler;
grant update (measurable, qualified, filter_reason, visitor_status) on ov.visits to ov_reconciler;

-- A person records, per analytics account, the consent basis under which that source collects (for example the
-- site's consent banner and the analytics tool's consent mode). Without it, new or returning stays unknown.
comment on column ov.accounts.meta is 'Account facts recorded at setup: ads currency; consentBasis for analytics sources (the consent mechanism under which the source collects), used to accept its new-or-returning flag as permitted first-party evidence.';
