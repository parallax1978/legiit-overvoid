-- Operating values stay editable (revision 2: frequencies are editable and then optimized), and being editable does
-- not justify a value (OD-20): the owner can record a new version from the dashboard only with the same basis every
-- record needs, and learning keeps tuning it from verified results. No staff role writes operating choices.
grant insert on ov.operating_choices to ov_web;
grant update (superseded_at) on ov.operating_choices to ov_web;
create trigger web_guard before insert or update or delete on ov.operating_choices for each row execute function ov.guard_web_write('owner', 'dashboard');

-- Defence in depth for the record itself, whoever writes it: an uncertainty and an applicability are stated, and the
-- scheduler interval rests on the selected host's documented scheduling or on measurements of the deployed pulse.
alter table ov.operating_choices add constraint operating_choice_stated check (length(uncertainty) > 0 and length(applicability) > 0);
alter table ov.operating_choices add constraint pulse_interval_has_basis check (
  key <> 'scheduler.pulse_interval_seconds'
  or jsonb_array_length(coalesce(basis->'providerRequirements', '[]'::jsonb)) + jsonb_array_length(coalesce(basis->'firstParty', '[]'::jsonb)) > 0
);
