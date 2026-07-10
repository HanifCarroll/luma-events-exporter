# Contributing

Thanks for improving luma-events-exporter.

## Local setup

~~~sh
bun install --frozen-lockfile
bun run typecheck
bun test
~~~

For a browser-backed smoke test, connect Chrome through the Playwriter
extension, then run:

~~~sh
bun run src/cli.ts doctor
bun run src/cli.ts export --limit 1
~~~

## Source contracts

The exporter intentionally uses narrow, auditable sources:

- Luma city-page event links from the explicit event-link selector.
- Event fields from an Event JSON-LD record on the event detail page.

Do not add a generic text, heading, title, class-substring, or hidden
page-state fallback when a source contract is missing. Make the contract change
explicit, update documentation and tests, and leave a clear warning when the
site does not provide the required structured data.

## Pull requests

Keep pull requests focused. Include:

- a concise explanation of the behavior change;
- tests for deterministic helpers or parsing behavior;
- a real browser smoke-test result for selector or extraction changes; and
- README updates when installation, output, or source contracts change.

Please be respectful and assume good intent in issues and reviews.
