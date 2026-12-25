# Design topics

Read the [design topics](../design-topics.md) of a project. Both endpoints only read: topics are Markdown files in `context/` and are written with the file API. The project name is checked as for every project route, and a project the file API hides is hidden here too (`404`).

Topic text is project data written by people and agents. Treat it, and everything derived from it, as untrusted.

## GET /api/projects/:name/design

```json
{
  "topics": [
    {
      "id": "D-002",
      "title": "Loans",
      "goal": "Volunteers see at any time which tool is out.",
      "file": "context/D-002-loans.md",
      "openQuestions": [{ "id": "who-may-extend-a-loan", "text": "Who may extend a loan?" }],
      "assumptions": [{ "id": "assumption-6f0e842918c2", "text": "2026-03-10, planner: …" }],
      "warnings": []
    }
  ]
}
```

Topics are sorted by number. Of two files with one number only the first is listed; its `warnings` name the other. A project without topics answers `{ "topics": [] }`.

A list answers within about 8 seconds. A topic it could not interpret by then is still listed, with its number and `file`, the name from the file name as `title`, an empty `goal`, no questions or assumptions, and a notice. Small topics are interpreted first, ones that failed before last, and what one request starts a later one finds done. Asking for one topic has no such budget.

Parsed texts are cached, up to 16 MB of text and 500 texts. If the texts of all topics do not fit, large topics may stay without interpretation in the list; asking for one of them delivers it.

## GET /api/projects/:name/design/:topicId

`topicId` is read like a link: `D-2` is `D-002`. `404` with `code: "TOPIC_NOT_FOUND"` if there is no such topic.

The response has the fields of a list entry and these:

| Field | Meaning |
|---|---|
| `content` | The text of the file, without a byte order mark. |
| `revision` | SHA-256 of the file's bytes. It is not the `version` of the file API, which a `PUT` expects. `null` if the file was not read. |
| `elements` | `[{ id, kind, title, text, relations, references }]` in the order of the file. |
| `sections` | `[{ id, title, text }]` in the order of the file. |

- A section's `text` is its Markdown without its elements. A section that occurs twice is one entry, at its first place. `title` is the fixed name in its usual spelling (`Open questions`), or the heading as written for an unknown section; `id` is made from the heading like an element id.
- `goal` and the `text` of sections and elements are Markdown cut out of the file. A link definition one of them uses but does not contain is added at its end (up to 64 KB per topic). The `text` of an assumption stays as written, because its id is made from it: a reference link in it comes without its definition.
- `kind` of an element is `screen`, `part`, `decision`, `question` or `other`.
- `text` is the Markdown below the element's heading, including the items listed as relations and references.
- `relations`: `[{ label, target }]`. `target` is `#element` in this topic, `D-001#element` in another one, `D-001` for a whole topic, or `null` if it leads nowhere.
- `references`: `[{ label, path, kind }]`, `kind` is `image`, `file` or `code`. A `path` to a file is relative to `context/`, decoded and without a fragment. A missing file or one outside `context/` keeps its entry and gets a notice. Code entries are not checked.

## Open questions and assumptions

A question has the id of its element; `text` is its heading. Assumptions have no heading: their id is `assumption-` and a short checksum of the text. It stays the same while the text does, also when the order or the line breaks change. The same text twice gets `-1`.

## Notices

`warnings` is a list of short English sentences, with the line where there is one. The request succeeded: an empty, broken or oversized file still answers `200`. What is reported, and the size limits, are in the [format](../design-topics.md#notices).
