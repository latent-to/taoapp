-- Holders lagged the stake snapshot by a full 7 minute refresh, so a wallet that
-- had already exited stayed among the top holders until the next run. The
-- refresh rereads staking-event history (about 15 seconds and hundreds of
-- millions of rows on dev). Every minute would keep that scan running
-- continuously, so the schedule is 3 minutes.

ALTER TABLE serving.subnet_holders_mv MODIFY REFRESH EVERY 3 MINUTE;
