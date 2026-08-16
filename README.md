# luma-events-exporter

[![CI](https://github.com/HanifCarroll/luma-events-exporter/actions/workflows/ci.yml/badge.svg)](https://github.com/HanifCarroll/luma-events-exporter/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/HanifCarroll/luma-events-exporter)](LICENSE)

Export Luma city events to source-grounded JSONL for agent or human review.

The default source is the Buenos Aires city page:

~~~text
https://luma.com/buenos-aires
~~~

The exporter discovers explicit event links on that page, visits the public
event pages, and reads the Event JSON-LD record supplied by Luma. It never
guesses event fields from generic page text, headings, titles, or hidden
page-state blobs.

This is an unofficial local automation tool. It is not affiliated with Luma.

## What it does

1. Opens a Luma city page in a real Chrome session through
   [Playwriter](https://github.com/remorses/playwriter).
2. Scrolls until the explicit event-link count and page height stabilize.
3. Discovers only links matching the verified city-page contract:

   ~~~css
   a.event-link.content-link[href^="/"]
   ~~~

4. Visits each event page and extracts only its Event JSON-LD record:

   ~~~css
   script[type="application/ld+json"]
   ~~~

5. Writes one JSON object per event plus a health summary.

The tool performs no registrations, messages, calendar writes, or other
third-party side effects.

## Quick start

Requirements:

- [Bun](https://bun.sh/)
- Playwriter available on your PATH
- Chrome with the Playwriter extension connected

~~~sh
git clone https://github.com/HanifCarroll/luma-events-exporter.git
cd luma-events-exporter
bun install --frozen-lockfile
bun run src/cli.ts doctor
~~~

Export the current Buenos Aires listings:

~~~sh
bun run src/cli.ts export
~~~

The command prints the JSONL path and the adjacent summary path. By default,
exports go to the ignored exports/ directory.

Exports also print progress while they run, including browser/session setup,
discovery counts, each detail batch, date filtering, final output paths, and
session cleanup. Playwriter's per-event logs stream directly instead of being
held until a batch ends.

## Export a date window

Use ISO 8601 timestamps with explicit offsets. The start is inclusive and the
end is exclusive.

~~~sh
bun run src/cli.ts export \
  --start "2026-07-06T00:00:00-03:00" \
  --end "2026-07-16T00:00:00-03:00"
~~~

Luma city cards do not provide the structured start time the exporter needs for
filtering. It therefore visits each discovered event page first, reads
startDate from Event JSON-LD, and then applies the date window. The summary
makes that work visible through attempted_detail_events,
events_in_time_range, skipped_outside_time_range, and
skipped_missing_start_time.

## Use another Luma city page

~~~sh
bun run src/cli.ts export --url "https://luma.com/buenos-aires"
~~~

The URL should be a Luma city page that uses the documented event-link
contract. If Luma changes the contract, discovery fails visibly instead of
falling back to broad page scraping.

## Common commands

~~~sh
# Inspect the local Playwriter and Chrome connection
bun run src/cli.ts doctor

# Write to an explicit path
bun run src/cli.ts export --out ./exports/luma-events.jsonl

# Visit only the first five discovered detail pages after full discovery
bun run src/cli.ts export --limit 5

# Increase the bounded detail batch (keep batches below Playwriter's transport ceiling)
bun run src/cli.ts export --detail-batch-size 1

# Reuse an existing Playwriter session
bun run src/cli.ts export --session 42

# Override the Playwriter binary
PLAYWRITER_BIN=/path/to/playwriter bun run src/cli.ts export
~~~

The exporter connects to the shared local Playwriter relay at `127.0.0.1` by
default. It never starts, replaces, or stops that relay, and cleanup deletes only
the Playwriter session it created. Set `PLAYWRITER_HOST` to use another relay.
Each browser script carries one tracked page through discovery and detail
phases. Detail rows are checkpointed after each page, and transient relay or
navigation failures reset and retry the current phase without discarding
completed rows. The detail batch and timeout defaults stay below Playwriter
0.4.0's observed transport ceiling.

Run bun run src/cli.ts --help for the complete option list.

## Output

Each JSONL line is a source-recorded event:

~~~json
{
  "source_platform": "luma",
  "source_url": "https://luma.com/buenos-aires",
  "event_id": "n72vxc3u",
  "title": "Founders Fit Club — Edición 01",
  "url": "https://luma.com/n72vxc3u",
  "canonical_url": "https://luma.com/n72vxc3u",
  "starts_at": "2026-07-11T10:00:00.000-03:00",
  "ends_at": "2026-07-11T12:30:00.000-03:00",
  "description": "Full Event JSON-LD description from Luma.",
  "organizer": [{ "name": "Ignacio Cesarani" }],
  "venue": {
    "name": "El Rosedal Garden",
    "address": "El Rosedal Garden, Buenos Aires, Buenos Aires, AR"
  },
  "offers": [],
  "warnings": []
}
~~~

The adjacent .summary.json reports:

- discovered_events: unique event links found after scrolling.
- attempted_detail_events: detail pages visited before filtering.
- events_in_time_range: structured start times inside the requested window.
- skipped_outside_time_range and skipped_missing_start_time: records excluded
  after structured detail extraction.
- written_events: JSONL rows kept for the requested window.
- successful_detail_events and failed_detail_events: extraction health across
  every attempted detail page.
- detail_errors: navigation failures or missing/ambiguous Event JSON-LD.

Rows with a source-contract failure retain an explicit warning or error. The
tool does not silently fill the missing data from a looser source.

## Development

~~~sh
bun install --frozen-lockfile
bun run typecheck
bun test
~~~

For a read-only browser smoke test:

~~~sh
bun run src/cli.ts doctor
bun run src/cli.ts export --limit 1
~~~

See [CONTRIBUTING.md](CONTRIBUTING.md) for selector-contract and pull-request
guidance.

## Privacy

The tool controls a browser session and writes event metadata from rendered
public pages. When the browser is logged in, Luma may personalize what it
shows. Review exports before sharing them.

## Security

See [SECURITY.md](SECURITY.md). Please do not disclose vulnerabilities in public
issues.

## License

[MIT](LICENSE) © 2026 Hanif Carroll.
