# ADR-0048: The bootstrap names the rules instead of embedding them

## Status
Accepted (2026-12-24, T-513)

## Date
2026-12-24

## Source
- Task: **T-513** (the bootstrap document bundled every rule section).
- Code: `buildBootstrapDocument` in `dashboard/rules-api.js`, `GET /api/projects/:name/bootstrap` in `dashboard/server.js`, `dashboard/test-bootstrap-rules.js`.

## Context
`GET /api/projects/:name/bootstrap` embedded the text of every rule section. The
rule texts made up most of a document of more than 100,000 characters, which
undid the lazy loading of ADR-0005. The external startup instruction and the
task handoff told agents to fetch it.

## Decision
1. **Rules are named, not included.** The default answer carries the rules
   manifest with its addresses filled in and when to load which section, then
   the task state and `PROJECT.md`. The manifest comes first, so a long or
   oddly formatted project text cannot push it out of sight.
2. **The answer says so itself.** It states that the rule texts are missing and
   gives a trigger for every section, so a client that still follows an older
   startup instruction does not work without rules unawares.
3. **The full text stays available on request.** `?rules=full` returns the
   document as it was assembled before. Any other value gives the default.
4. **Same path, changed default.** The endpoint, its status codes and its
   content type are unchanged, and it still answers `503` when `PROJECT.md` or a
   rule section cannot be read.
5. **A long `PROJECT.md` loses whole sections (T-510).** The default answer
   allows it 12,000 characters. A longer file is no longer cut in the middle of
   a section: whole sections are left out, rule sections last, each named where
   it is missing, with the count and the address of the file above the block.
   The project-context hook uses the same selection. `?rules=full` keeps the cut
   after 12,000 characters.

## Consequences
- A start through the bootstrap costs a fraction of the former size.
- A client that relied on the rule texts being there has to follow the addresses
  in the answer, or add `?rules=full`.
- The installed external snippet of an older version keeps working; re-running
  `install-trigger.mjs` updates its wording.
- A new rule section needs a line saying when to load it, or
  `test-bootstrap-rules.js` fails.

## Alternatives considered
- **Opt-in for the small answer.** Rejected: every installed startup instruction
  calls the path without a parameter and would have kept loading everything.
- **A new endpoint.** Rejected: same reason, plus a second document to maintain.
