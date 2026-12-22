# schedule

Times are strings `"HH:MM"` on a 24-hour clock, always two digits each, from `"00:00"` to
`"23:59"`. An interval is a pair `(start, end)` with `start` earlier than `end`.

## `merge_busy(intervals)`

Returns the busy intervals merged and sorted by start, as a list of `(start, end)` pairs.

- The input may be in any order and may contain intervals nested in one another.
- Two intervals merge when they overlap **or touch** (`("09:00", "10:00")` and
  `("10:00", "11:00")` become `("09:00", "11:00")`).
- An empty input gives an empty list.

## `free_slots(busy, day_start, day_end, min_minutes=1)`

Returns the gaps between busy intervals inside the working day, in order, as a list of
`(start, end)` pairs.

- `busy` is treated as `merge_busy` would treat it.
- Busy time outside `[day_start, day_end]` is ignored; an interval that crosses an edge of the
  day is cut at that edge.
- A gap is returned only when it lasts at least `min_minutes` minutes (a gap of exactly
  `min_minutes` is returned).
- No busy time gives the whole day as one slot; a day fully covered gives an empty list.

## Errors

Both functions raise `ValueError` when a time is not a valid `"HH:MM"` string (`"9:00"`,
`"24:00"`, `"10:60"` and `"noon"` are all invalid), and when an interval, or the day itself,
does not have its start earlier than its end.
