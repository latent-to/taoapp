CREATE TABLE feedback.mcp_assistant_feedback_log
(
    `timestamp` DateTime64(3) CODEC(Delta(8), ZSTD(1)),
    `walletAddress` String,
    `userQuery` String CODEC(ZSTD(1)),
    `response` String CODEC(ZSTD(1)),
    `toolsUsed` Array(String) CODEC(ZSTD(1)),
    `paramsUsed` Array(JSON) CODEC(ZSTD(1)),
    `modelUsed` String,
    `feedback` String CODEC(ZSTD(1)),
    `sessionMemory` String DEFAULT '{}'
)
ENGINE = SharedMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}')
ORDER BY timestamp
SETTINGS index_granularity = 8192;
