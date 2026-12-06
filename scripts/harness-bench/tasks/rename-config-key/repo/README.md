# tiny client

Settings live in `config.json`:

| key | meaning |
|---|---|
| `base_url` | where requests go |
| `timeout_seconds` | per-request timeout |
| `max_retries` | how many times a transient failure is retried before giving up |

Run the tests with `python3 -m unittest -v`.
