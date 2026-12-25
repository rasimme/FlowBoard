# ADR-0047: Specs are changed through the spec route, guarded by the file version

## Status
Accepted (2026-12-24, T-511)

## Date
2026-12-24

## Source
- Task: **T-511** (existing specs could not be updated through the API).
- Code: `PUT /api/projects/:name/specs/:taskId` in `dashboard/server.js`, `replaceFileSynced` in `dashboard/spec-links.js`, `dashboard/test-spec-update.js`.

## Context
`POST /api/projects/:name/specs/:taskId` only creates a spec and answers `409`
once a task has one. The agent rules forbid writing spec files through the file
API. An agent that had to correct a spec therefore had no permitted way to do it.

## Decision
1. **A second verb on the same path.** `PUT` replaces the content of the linked
   spec. Link and file name stay; creating stays `POST`.
2. **The version is mandatory.** `expectedVersion` is the file API's `version`,
   an opaque string: `mtime:size`, plus a digest of the content where the volume
   keeps its file times, the change time included, in steps of 10 ms or coarser
   (exFAT, HFS+, FAT32). Missing is `400`, stale is `409`; both report the
   current version and leave the file as it is. There is no force flag. The file
   is compared once more right before it is swapped, so an edit made on disk
   during the write stays.
3. **Only the task's own spec.** The target must be a file in `specs/` that no
   other task links, the same ownership rule task delete follows. A linked
   `context/` document or a shared file is a shared document and is edited
   through the file API.
4. **The path rules of the file API.** The link is authorized by the same
   resolved-path check before anything is written. That check knows the spec
   index by the file it is, not only by its name.
5. **The file API takes the version too.** Its `PUT` accepts an optional
   `expectedVersion` and answers `409` on a mismatch. The agent rules require it
   for every change of an existing file, so the hand-over of a shared document
   to the file API does not reopen the overwriting this decision closes.
6. **One size limit.** Specs are read, handed out and written up to 15 MB.

## Consequences
- Agents correct specs without bypassing the rules, and an edit made in the
  meantime is not lost.
- A caller has to read a spec before changing it.
- A spec that several tasks share cannot be changed through this route. The file
  API writes up to 100 KB, so a larger shared document cannot be changed through
  the API.
- A file API caller that leaves `expectedVersion` out still overwrites as
  before. The dashboard editor did so until T-543-10; it sends the version now.
- On a volume with fine file times, a tool that replaces the content with text of
  the same length and then sets the old modification time again leaves the
  version unchanged. Such an edit is not noticed.

## Alternatives considered
- **Optional `expectedVersion`.** Rejected: a caller that leaves it out would
  silently overwrite other edits, which is the case the route exists to prevent.
- **Allowing agents to write specs through the file API.** Rejected: it has no
  version check and knows nothing about which task a file belongs to.
