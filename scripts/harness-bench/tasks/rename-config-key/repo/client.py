from settings import Settings, load


class TransientError(Exception):
    pass


def fetch(settings: Settings, send) -> str:
    """Call `send()` until it succeeds, giving up after the configured number of retries."""
    attempts = 0
    while True:
        try:
            return send()
        except TransientError:
            attempts += 1
            if attempts > settings.max_retries:
                raise


def fetch_default(send) -> str:
    return fetch(load(), send)
