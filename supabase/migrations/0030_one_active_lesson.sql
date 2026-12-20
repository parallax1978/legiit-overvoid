-- One active lesson per scope and dimension (plan section 10, learning). Learning runs one at a time (an advisory
-- lock in the learn handler); this index keeps the invariant in the database too, so two runs due in the same pulse
-- can never both record the same lesson. A lesson is superseded, expired or rolled back before its successor is
-- recorded, in the same transaction.
create unique index lessons_one_active on ov.lessons (scope, dimension) where status = 'active' and dimension is not null;
