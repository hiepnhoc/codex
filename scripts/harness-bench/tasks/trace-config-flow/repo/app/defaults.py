"""Built-in settings. Keys are dotted paths; values are integers."""

DEFAULTS = {
    "retry.default.attempts": 3,
    "retry.default.delay_ms": 200,
    "retry.batch.jitter_ms": 50,
    "retry.bulk.attempts": 8,
    "retry.bulk.delay_ms": 1500,
    "retry.stream.delay_ms": 20,
    "export.delay_ms": 1000,
    "export.batch.size": 500,
}
