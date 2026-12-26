-- Owner instruction, 2026-12-26 (D-098): no model reviews a piece, when it is written or when it is sent. A clearance
-- is then the seller-rule classifier's verdict alone, so a row no longer has to carry a reviewer's result. Rows already
-- written are untouched (clearances stay immutable).
alter table ov.clearances drop constraint clearances_check;
