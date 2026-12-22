"""Environment variables that override a setting. One variable per setting."""

ENV_KEYS = {
    "SYNC_RETRY_ATTEMPTS": "retry.default.attempts",
    "SYNC_RETRY_DELAY_MS": "retry.default.delay_ms",
    "SYNC_BATCH_BACKOFF_MS": "retry.batch.jitter_ms",
    "SYNC_BULK_TRIES": "retry.bulk.attempts",
    "SYNC_BULK_PAUSE_MS": "retry.bulk.delay_ms",
    "SYNC_STREAM_DELAY_MS": "retry.stream.delay_ms",
    "EXPORT_BATCH_DELAY_MS": "export.delay_ms",
    "EXPORT_BATCH_SIZE": "export.batch.size",
}
