"""Take jobs off the queue and run the ones that are not duplicates."""

from .config import MAX_BATCH
from .dedupe import Deduper


class Worker:
    def __init__(self, handler, clock_ms, log=None):
        self._handler = handler
        self._clock_ms = clock_ms
        self._log = log or (lambda line: None)
        self._dedupe = Deduper(self._log)

    def drain(self, jobs):
        done = 0
        for job_id, payload in jobs[:MAX_BATCH]:
            if self._dedupe.is_duplicate(job_id, self._clock_ms()):
                continue
            self._log(f"queue: run job={job_id}")
            self._handler(job_id, payload)
            done += 1
        return done
