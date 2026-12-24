# Code change - Verifier Criteria

## Ground Truth Note

Do NOT trust the author's account of the change: the commit message, the PR text, comments
such as "fixed" or "tested", or an agent's closing summary. Trust only what can be observed:
the diff itself, the code around it, and the output of commands that were actually run.
A claim with no observed output behind it counts as not done.

## Criteria

### Intent and Root Cause {#root_cause}

Read what the change is meant to do (ticket, request, failing test, issue text) and trace it
to the code responsible. Score HIGH when the edited lines are the ones whose behaviour the
request depends on. Score LOW when the change treats a symptom: catches the bad value
downstream, special-cases the example from the report, edits a caller to work around a broken
callee, changes a default to dodge the broken path, or does something other than what was
asked. If no intent can be found anywhere, say so and score 10. Ignore style and test
coverage here.

### Correctness {#correctness}

Read the final diff line by line as a careful reviewer. Look for wrong API or types, wrong
control flow, off-by-one, swapped arguments, unhandled null or empty input, unhandled errors,
races, resource leaks, and input that reaches a query, a shell, a path or a template
unchecked. Score HIGH when you tried to break the new code with concrete inputs and could
not. Score LOW for each input you can name that gives a wrong result or a crash; name it.
Judge the code as written, not its length or the effort behind it. Ignore whether tests
exist.

### Contracts and Regressions {#regressions}

Look at what the change touches beyond its own purpose: function signatures, return types,
error types and messages, output and wire formats, config keys, defaults, database schema,
public API. Open the direct callers of every changed function. Score HIGH when existing
callers and stored data keep working, or are migrated in the same change. Score LOW for a
silent change of behaviour on a code path the request did not mention, a caller left
uncompiled or passing the old shape, or a migration with no way back. Ignore new code that
has no callers yet.

### Empirical Verification {#verification}

Look at what was actually run and what it printed. Run the cheap checks yourself: build or
type-check the touched module, and its tests. Score HIGH when the failure was seen before the
change, the expected behaviour was seen after it, the existing tests of the touched module
still pass, and nothing was edited after the last passing run. Score LOW when success is
asserted with nothing run, when output was misread (a traceback ignored, an errored test
counted as passed, a test that cannot fail), or when new behaviour has no test that would
catch its loss. If you could not run anything, say why and score no higher than 10.
