# sync service

Workers pull records from upstream systems. Every worker retries failed calls; how often and
how long is configured per profile. Configuration comes from `app/defaults.py` and can be
overridden from the environment (`app/env_overrides.py`).
