"""Push records in batches, pausing between batches."""

import time

from ..settings import load


def run_export(records, push, sleep=time.sleep):
    settings = load()
    size = settings["export.batch.size"]
    for start in range(0, len(records), size):
        push(records[start:start + size])
        sleep(settings["export.delay_ms"] / 1000)
