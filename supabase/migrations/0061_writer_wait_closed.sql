-- Owner instruction, 2026-12-26 (D-100): no writing test decides what goes out. The record that production waited
-- for a tested writer has lost its cause and would stay on the Overview, since nothing passes a test any more to
-- close it. Closed once here; work that still waits for a model records it again at its next attempt.
update ov.exceptions set state = 'resolved', resolved_at = now()
 where kind = 'capability' and scope = 'capability:no_qualified_model' and state = 'open';
