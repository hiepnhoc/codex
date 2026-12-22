"""Drop a job that was already accepted a short while ago."""

from .config import DEDUPE_WINDOW_S


class Deduper:
    """Remembers when each job id was first accepted.

    A job is a duplicate while less than the window has passed since it was accepted.
    Duplicates do not extend the window: it always counts from the accepted occurrence.
    Once the window has passed (age equal to the window counts as passed), the job is
    accepted again and the window restarts from that moment.
    """

    def __init__(self, log=None):
        self._accepted_at_ms = {}
        self._log = log or (lambda line: None)

    def is_duplicate(self, job_id: str, now_ms: int) -> bool:
        accepted = self._accepted_at_ms.get(job_id)
        if accepted is not None:
            age = now_ms - accepted
            if age < DEDUPE_WINDOW_S:
                self._log(f"dedupe: hit job={job_id} age_ms={age} window={DEDUPE_WINDOW_S}")
                return True
            self._log(f"dedupe: miss job={job_id} age_ms={age} window={DEDUPE_WINDOW_S}")
        self._accepted_at_ms[job_id] = now_ms
        return False
