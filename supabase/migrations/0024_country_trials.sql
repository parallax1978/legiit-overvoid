-- Bounded trials per country (family 21; OD-04, OD-22, OD-23). Where a country's demand is corroborated but Legiit
-- has no verified results there yet, selection opens one trial for that country: limited to the sample its decision
-- needs and labelled as an assumption. The app may open a trial; only learning decides it, on verified outcomes.
alter table ov.experiments add column subject text;
create unique index experiments_running_subject on ov.experiments (subject) where state = 'running';
grant insert on ov.experiments to ov_app;
