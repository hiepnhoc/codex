"""Pull records, retrying a failed fetch."""

import random
import time

from ..retry import policy_for


def run_sync(profile: str, fetch, sleep=time.sleep):
    policy = policy_for(profile)
    last_error = None
    for _ in range(policy.attempts):
        try:
            return fetch()
        except IOError as error:
            last_error = error
            sleep((policy.delay_ms + random.randint(0, policy.jitter_ms)) / 1000)
    raise last_error
