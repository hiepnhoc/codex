The folder `docs/` describes a product called Harbor as of version 2.4. The documents were written at different times and some are out of date; work out which statements are still in force. Do not edit the documents. Write a file `answers.json` in the repository root with exactly these keys:

- `team_upload_limit_mb_eu`: the upload limit, in MB, for the Team plan in the EU region (integer)
- `free_retention_days`: how many days files of the Free plan are kept (integer)
- `sso_ga_version`: the first version in which SSO was generally available (string such as `"1.0"`)
- `plans_with_audit_log`: the plans that include the audit log, sorted alphabetically (list of strings)
