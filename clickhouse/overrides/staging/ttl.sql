-- Raw tables: 30 days
ALTER TABLE raw.refined_extrinsics_v2 MODIFY TTL timestamp + toIntervalDay(30);
ALTER TABLE raw.events_processed_v3 MODIFY TTL timestamp + toIntervalDay(30);
ALTER TABLE raw.metagraphs MODIFY TTL toDateTime(1680572000 + (block_number * 12)) + toIntervalDay(30);

-- Default tables: 30-60 days
ALTER TABLE default.dynamic_info_all_subnets MODIFY TTL toDateTime(1680572000 + (block_number * 12)) + toIntervalDay(30);
ALTER TABLE default.staking_events_all_subnets MODIFY TTL toDateTime(1680572000 + (block_number * 12)) + toIntervalDay(30);
ALTER TABLE default.balance MODIFY TTL timestamp + toIntervalDay(30);
ALTER TABLE default.stake_info MODIFY TTL timestamp + toIntervalDay(60);

-- Serving tables (DateTime64 needs cast): 90 days
ALTER TABLE serving.analytics_macro MODIFY TTL toDateTime(timestamp) + toIntervalDay(90);
ALTER TABLE serving.tao_coin_metrics MODIFY TTL toDateTime(timestamp) + toIntervalDay(90);
ALTER TABLE serving.fear_greed_index MODIFY TTL toDateTime(timestamp) + toIntervalDay(90);
