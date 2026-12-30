# Design topic format

A design topic is a Markdown file that says what should be true in the end. The [concept](../concepts/design-topics.md) explains why topics exist and what they are not. This page describes the file.

> **State:** FlowBoard reads topics as this page says: the [design endpoints](api/design.md) return their text, elements, relations and notices. They also create and change topics, keep every version, and say how far a topic is: from its tasks, from the comparison with the whole of it, and from your approval. The dashboard [shows them](../guide/how-to/read-design-topics.md) under Design.

A complete example lies next to this page: [`D-002-loans.md`](design-topic-example/design/D-002-loans.md) uses everything described here, [`D-001-members.md`](design-topic-example/design/D-001-members.md) is a short topic it links to.

## File

`design/D-<number>-<name>.md` in the project directory. A file directly in `design/` is a topic if its name matches this pattern, upper and lower case included:

```
^D-([0-9]+)-(.+)\.md$
```

- **Number:** three digits, more only from 1000 on. Leading zeros do not count: `D-1-…` and `D-0001-…` are read as `D-001`, with a notice about the spelling.
- **Id:** `D-` and the number with at least three digits. `D-002-loans.md` is `D-002`. Links are read the same way, so `D-2#loan` is `D-002#loan`.
- A number is used by one topic and never again. A new topic takes the highest number plus one; deleted topics count, as far as FlowBoard has read them or a task refers to them. If two files have the same number, the first file name counts, compared by Unicode code points. The other one is only named in the notice.
- **Name:** for people, any characters. Lower-case ASCII letters, digits and hyphens cause the least trouble. Renaming the file keeps the topic, as long as the number stays.
- The directory is called exactly `design/`. Some volumes also find `Design/` under that name: nothing is read or written there then, and FlowBoard says to rename it. It does so too if `design` is a file. FlowBoard renames nothing itself.
- Every other file is no topic and gets no notice, for example `d-001-loans.md`, `D-001.md`, a file in a subdirectory, or `D-001-loans.md` in `context/`. FlowBoard never changes one of them.
- A topic file that is a symbolic link is read only if it leads to a file inside `design/`. Otherwise it is listed without its text, with a notice. A `design/` that is itself a link to another place holds no topics.
- **Text:** UTF-8, read as CommonMark. A byte order mark at the start is skipped. Bytes that are not UTF-8 become replacement characters, with a notice.

## Structure

```markdown
# <Title>

<Goal: one or two sentences.>

## <Section>

### <Element>

<Text>

- <label>: [<name>](#<element>)
```

- The **title** is the first heading of the first level.
- **Sections** are headings of the second level, **elements** headings of the third level. Deeper headings belong to the text around them.
- The **goal** is all text that is in no section and no element, normally the text between the title and the first section.

Only the title is needed for a valid topic. What is missing is left out: no empty sections, no placeholders.

Headings inside code, quotations and list items are plain text: they structure nothing and get no id.

Unusual structure is read like this, always with a notice:

| Case | Read as |
|---|---|
| No title, or an empty one | The name in the file name stands in for it. |
| Another first-level heading | A section with that name. |
| Text or headings before the title | Text belongs to the goal, headings count as usual. The title ends the section before it. |
| An element before the first section | An element of kind `other`. It ends the goal. |
| The same section twice | One section, with the content in the order of the file. |
| A heading under Assumptions | An element of kind `other`. List items below it are its text, not assumptions. |
| A list item directly under Open questions | Text of the section. A question needs a heading. |
| A YAML header | Kept in the file, not interpreted. The topic starts after it. |

A YAML header starts with `---` in the first line and ends with the next line `---`. No line between them is blank or starts with `#`; otherwise it is ordinary text.

## Sections

Every section is optional. The names are fixed and English, whatever language the text is in; upper and lower case do not matter, anything else does. This is the usual order, but the order has no meaning.

| Section | What it says |
|---|---|
| Why | The problem and who has it. |
| Behavior | What people and programs can rely on. One statement per list item, each one checkable. |
| Limits | What must not happen and what is left out on purpose. |
| What goes away | What exists today and will not exist any more. |
| Screens | One element per screen, with its image. The text says what the image decides. |
| Parts | The things the topic consists of, one element each, and how they relate. |
| Decisions | One element per decision by the people responsible, starting with date and who decided. |
| Assumptions | One list item per assumption an agent made to keep going: date, who, a colon, the assumption. |
| Open questions | One element per question that waits for a person. |

- An answered question moves to Decisions. So does an assumption once a person confirms it. FlowBoard [does both](api/design.md#post-apiprojectsnamedesigntopicidanswers) when somebody settles them in the dashboard, and leaves the rest of the text to the next agent.
- Dates are written `YYYY-MM-DD`. An entry without date or name still counts.
- Assumptions are the one section made of list items. Each top-level item is one assumption, with everything nested in it. Assumptions have no heading and nothing can link to them, but they can [link to what they show](#images-of-a-question-or-an-assumption).
- Questions and assumptions are for the person who decides, see [below](#questions-and-assumptions).
- Only headings under Open questions count as questions. A sentence such as "None at the moment." is plain text.
- Images decide the look, text decides behavior and limits.
- A topic says nothing about progress: no status, no task list, no check marks, no approval. That comes from the tasks, and FlowBoard keeps [what was compared and approved](api/design.md#state-and-last-check) beside the versions.

Any other section is kept and shown, with a notice. Its elements are of kind `other`.

### Questions and assumptions

Only what a person has to decide belongs here: goal, behavior, look, cost or risk. Technical details are settled by whoever does the work, and are written in the task, its spec or an ADR. An assumption is in the topic only if the person would notice it in the result.

Both have to make sense to somebody who knows nothing about the work behind them. This is how a question is written:

```markdown
### Who may extend a loan?

Nobody can extend a loan today, so some tools come back late.

- Only volunteers: they keep the overview, but somebody has to be at the counter.
- Members too, through the reminder: less work, and tools stay away longer.

Recommended: Members too, once per loan. Most tools are free the week after.

- concerns: [Loan](#loan)
```

- The heading is a question in everyday words, without names from the code.
- The text says what it is about, then two or three possible answers, each with what follows from it.
- A paragraph or a list item that starts with `Recommended:` is the recommendation. The word is fixed and English, like the names of the sections. The dashboard can put this one paragraph in the field for the answer; more of the reasons can follow in another one.
- It makes sense without the rest of the page. The dashboard shows it on its own, so "the images above" or "see below" lead nowhere there.
- None of this is required. A question without a text still counts, and the dashboard says that it has no explanation.
- If a test or the work itself settled a question, the result is confirmed by the person before it becomes a decision. Until then it stands below the question, with the recommendation that follows from it.

#### Answers to choose from

The answers of a question are given as data too (T-557), so that a view can offer them as buttons. This is no other format, and nothing is guessed: they are given only if the text below the question has

- exactly one list; one inside a quotation or an item is one too many,
- with two or three items of the form `Name: what follows`. Links, references, code entries, a `source` line and `Recommended:` in it do not count,
- each a single paragraph. The name is up to 40 characters before the first colon, without a link, image or HTML, and white space follows the colon,
- and no name twice.

An answer stands out if `Recommended:` says exactly its name; upper and lower case and a full stop at the end do not matter. `Recommended: Yes.` names the answer `Yes`, `Recommended: Yes. Late loans are found at once.` does not: put the reasons in another paragraph. If two recommendations differ, none counts.

In every other case, and if the text is [too long](#limits) for a list of questions, there are no answers. The question, its recommendation and an answer in one's own words work as before.

#### Images of a question or an assumption

A question about the look names the images it is about, with the links there are for every element: `shows` for an element that has them, `file` for an image of its own.

```markdown
### Should the counter list look like this?

The list has one row per tool now, and late loans are red. Nothing of it is built yet.

- Yes: the list is built like in the two images.
- Only the rows: late loans stay as they are.

Recommended: Yes. Late loans are found at once.

- shows: [Counter list](#counter-list)
- file: [late-loan.png](assets/D-002/late-loan.png)
```

An assumption has the same link as an item nested in it:

```markdown
- 2026-03-10, agent planner: The newest loan is at the top of the list.
  - shows: [Counter list](#counter-list)
```

The dashboard shows these images with the question or the assumption. The rule is: **its own images, and those of the elements it links to itself.** The label does not matter, and the element can be in another topic. It is one step and no more: if a question concerns a part, the screens that show this part are not taken along, because most questions about a part are not about its look. Link the screens then.

- Images are references of kind [`image`](#references). They are named by the heading of their element, one of the question itself by its name, with the label before it unless that is `file`.
- Below an assumption only links to elements count, not files: a `file` item with an image there gets a notice. Put the image in an element under Screens and link to that.
- A link below an assumption stays part of its text and so of its id. It has to be indented, one level and no more. At the left edge it is read as an assumption of its own, with a notice.

## Elements

An element is a third-level heading with everything below it up to the next heading of the first three levels. Its kind follows from the section:

| Section | Kind |
|---|---|
| Screens | `screen` |
| Parts | `part` |
| Decisions | `decision` |
| Open questions | `question` |
| Every other section | `other` |

### Ids

The id of an element is made from its heading:

1. Take the visible text: formatting is dropped, a link or code counts with its text, images and HTML tags count as nothing. The title given for the heading keeps its HTML, as text.
2. Change it to lower case, independent of the language.
3. Keep letters, combining marks and digits of every language (Unicode categories L, M and N), `-` and `_`. Every white-space character becomes one `-`. Everything else is dropped, invisible variation selectors too.
4. Bring the result into Unicode form NFC.
5. If nothing is left, the id is `untitled`, with a notice.
6. If the id is taken, append `-1`, `-2` and so on, and use the first one that is free.

Step 6 goes through the file from top to bottom and counts the headings of **all six levels**, title and section names included. So use every heading only once. A title, section or element whose id was taken gets a notice; deeper headings may repeat.

These headings in one file, in this order, get these ids:

| Heading | Id |
|---|---|
| `# Tool loans` | `tool-loans` |
| `## Parts` | `parts` |
| `### Who may extend a loan?` | `who-may-extend-a-loan` |
| `### Search & replace` | `search--replace` |
| `### The **new** list of [tools](#tool)` | `the-new-list-of-tools` |
| `### snake_case and re-use` | `snake_case-and-re-use` |
| `### Rückmeldung` | `rückmeldung` |
| `### Ru&#x308;ckmeldung` | `rückmeldung-1` |
| `### हिन्दी` | `हिन्दी` |
| `### &#x26A0;&#xFE0F; Risk` | `-risk` |
| `### Tool` | `tool` |
| `### Tool 1` | `tool-1` |
| `### Tool` | `tool-2` |
| `### ???` | `untitled` |
| `### !!!` | `untitled-1` |
| `#### Steps` | `steps` |
| `### Steps` | `steps-1` |

A link target goes through the same steps before it is compared, without 5 and 6: first `%` sequences are decoded once (one that is not valid stays as it is), then steps 2 to 4. In the file above:

| Target | Id it leads to |
|---|---|
| `#rückmeldung` | `rückmeldung` |
| `#Rückmeldung` | `rückmeldung` |
| `#r%C3%BCckmeldung` | `rückmeldung` |
| `#ru%CC%88ckmeldung` | `rückmeldung` |
| `#tool-2` | `tool-2` |
| `#???` | none |

A new heading is a new id: links to the old one then only reach the topic, with a notice. Change the links in the same edit, or keep the heading.

## Relations

A relation is a list item inside an element, made of a label, a colon and one link to an element:

```markdown
- contains: [Tool](#tool)
- belongs to: [Member](D-001#member)
```

- `#tool` is an element of the same topic, `D-001#member` one of another topic in the same project. A topic's own id changes nothing: in `D-002`, `D-002#gone` is read like `#gone`.
- The label is free. It reads as a sentence from this element to the target: "Loan contains Tool". Common ones are `contains`, `belongs to`, `shows`, `creates` and `concerns`.
- One link per item. For two targets write two items, also with the same label.

The form is exact: a top-level item of a list in the element, whatever its marker; a label in plain text without a colon; a colon; one link written `[name](target)`; nothing else. White space around the colon, formatting inside the name and a link title do not matter. An item that comes close is never guessed at. It stays text, with a notice, if

- it is inside an element, has a colon before its first link or image, and at least one of its links or images leads to something other than a web address, or
- it has the exact form but is not inside an element. Assumptions are excepted: there a colon follows the name, and an item right below one is [its link](#images-of-a-question-or-an-assumption).

A sentence with a link and no colon before it is ordinary text. In the element of a topic `D-002` that contains `#loan` and `#tool`:

| Markdown | Read as | Notice |
|---|---|---|
| `- shows: [Loan](#loan)` | relation to `#loan` | no |
| `* shows: [Loan](#loan)` | relation to `#loan` | no |
| `- shows: [Loan](D-002#loan)` | relation to `#loan` | no |
| `- uses: [Members](D-001)` | relation to the whole topic `D-001` | yes, names no element |
| `- shows: [Gone](#gone)` | relation without a target | yes |
| `- shows: [Gone](D-099#gone)` without such a topic | relation without a target | yes |
| `- shows: [Gone](D-001#gone)` | relation to the whole topic `D-001` | yes |
| `- shows: [Loan](#loan).` | text | yes |
| `- shows: [Loan](#loan), [Tool](#tool)` | text | yes |
| `- **shows**: [Loan](#loan)` | text | yes |
| `- shows: the [Loan](#loan)` | text | yes |
| `- shows: [Loan][loan]` with a link definition | text | yes |
| `- shows: [Loan](#loan)` nested in another item | text | yes |
| `- shows: [Loan](#loan)` nested in an assumption | relation of the assumption to `#loan` | no |
| `- shows: [Loan](#loan)` with an item nested in it | text | yes |
| `- see [Loan](#loan) for more` | text | no |
| `- source: [Manual](https://example.org)` | text | no |
| ``- source: `app.pen`, page “Phone”, frame “Settings”, `q7XbT`, 2026-03-02`` | text | no |
| `- file: [List](assets/D-002/loan-list.png)` | reference, `image` | no |
| `- file: [Topic](D-001-members.md#member)` | reference, `file` | yes, a topic is linked as `D-001#member` |
| `- file: ![List](assets/D-002/loan-list.png)` | text | yes |
| ``- code: `src/loans/`, `POST /loans` `` | two references, `code` | no |
| `- code: src/loans/` | text | yes |

## References

A reference has the same exact form as a relation, but its target is a file:

```markdown
- file: [loan-list.png](assets/D-002/loan-list.png)
```

The target decides, as it is written, before anything is decoded. It makes a relation if it starts with `#`, or is `D-<number>` with or without `#` and an id. It is a web address if it starts with `//` or with a scheme and a colon, such as `https:` or `mailto:`; a scheme is a letter followed by at least one more letter, digit, `+`, `.` or `-`. Every other target is a path.

- The path is relative to the topic, so it starts in `design/`, and must stay there, also after symbolic links are followed. The one exception is Markdown (`.md`) in `context/` and `specs/` of the same project, such as `../context/opening-hours.md`. `%` sequences are decoded once; write spaces as `%20`. Everything from the first `#` on is not part of the path.
- Files ending in `.png`, `.jpg`, `.jpeg` or `.webp`, in upper or lower case, are of kind `image`. All others are of kind `file`.
- What is displayed is a PNG, JPEG or WebP image of up to 5 MB, by its content. SVG is not, and HTML only as a [prototype](#prototypes). See [images](api/design.md#images) for uploading them, and for the checksums versions keep.
- **An image written as `![…](…)` is no reference, anywhere in a topic.** It stays in the text and gets a notice. Use `- file: […](…)`.
- Keep the images of a topic in `design/assets/D-<number>/`, where uploaded ones go. Never replace an image: a new state gets a new file name, so that older versions of the topic keep theirs.

### Prototypes

A clickable prototype (T-543-24) is one HTML file with everything in it, referred to like an image:

```markdown
### Return dialog

What a volunteer fills in when a tool comes back.

- file: [return-dialog.html](assets/D-002/return-dialog.html)
- file: [return-dialog.png](assets/D-002/return-dialog.png)
```

- It lies in `design/assets/D-<number>/`, ends in `.html`, is UTF-8 and has up to 5 MB. HTML in another place or with another ending stays a file whose path can be copied, with a notice.
- **The first image of the same element is its preview.** It stands for the prototype on the page and is shown wherever the prototype cannot run. So give each prototype an element of its own. Without an image the page says that there is none yet.
- A new state gets a new file name, as for images. Name the prototype and its image alike, so that people find both.
- A larger one stays where it is: link to the original in the text, and add images of its most important screens.
- Text and images say what counts. If the prototype says something else, that is a question.
- Nothing is loaded from elsewhere: fonts, images and scripts have to be in the file. Storage and cookies are refused, links to other pages do nothing, forms are not sent and call no `submit`. Several screens in one file work with `#…` or with scripts.

Where it runs, and why not everywhere, is in [ADR-0052](../adr/0052-prototypes-run-only-with-proven-isolation.md).

### Frames of a `.pen` file

A `.pen` file has several pages and a large canvas, and a topic is about single frames of it (T-543-25). So the topic gets an image of each frame that matters, one per screen or state, and below the image where it is from:

```markdown
### Settings, dark

- file: [Settings, dark](assets/D-002/settings-dark.png)
- source: `~/repos/app/design/app.pen`, page “Phone”, frame “Settings / Dark”, `q7XbT`, commit `1a2b3c4`
```

- The line names file, page, name and `id` of the frame, and the state of the file the image shows: a commit or a date. It is text, not a reference, so the file can lie anywhere, also in another repository or on a network drive. It stays where it is and is never copied to `design/`.
- **Agents read only this frame**, for distances, colors and texts, never the whole file: `jq 'first(.. | objects | select(.id? == "q7XbT"))' app.pen`. A frame can be large as well; then ask for single properties.
- The image counts. If the frame says something else, that is a question. If the file cannot be reached, the image is enough, and the agent says so.
- FlowBoard does not show `.pen` files and does not notice when one changes. A new state gets a new image with a new file name and a new line.

### Places in the code

Places in the code are written as code, not as links, separated by commas:

```markdown
- code: `src/loans/`, `POST /loans`
```

Each entry is one reference of kind `code`. They lie outside the project directory, so nothing checks them. An item that starts with `code:` in any case and has no link, but does not have this form or is not at the top level of a list in an element, is text, with a notice. A web address is an ordinary link: it is neither loaded nor checked.

## Notices

Nothing in this format is enforced. A mistake leads to a notice next to the topic, never to a refusal, and the text is always kept and shown. There is a notice for:

- a number used by two files, or not written with three digits,
- a file that is empty or not readable as text, and a missing title,
- every case in the table under *Structure*, and an unknown section,
- a title, section or element whose id was taken, and an element without a usable id,
- a relation without an element as its target, and a reference to a file that does not exist or leads [where it must not](#references),
- an image that is none of the three types or over 5 MB, and one that was replaced or removed since FlowBoard first saw it,
- a prototype that is no HTML in UTF-8, too large, replaced or removed, and HTML that is not where prototypes lie,
- a link to the file of a topic, and an image written as `![…](…)`,
- a list item that comes close to a relation, a reference or a code entry,
- a topic file that cannot be read, a version that is not known at the moment, and a text beyond the limits below.

## Versions

FlowBoard numbers the texts of a topic: 1, 2, 3 and so on. A number is never used for another text again.

- A new version comes from every change of the content, through the API or directly in the file. An edit of the file is noticed when the topic is read next; what was in the file in between and was never read is not kept.
- White space alone is no change. It is saved, and the version stays.
- Edits of the file within two minutes are one version. Not if the version before them is used by a task, was compared or approved, was written through the API, or is the first one: then they make a new one.
- A correction of language can be saved as `editorial`: it replaces the text of the current version. So does an assumption that is confirmed as it stands. Deciding differently, answering a question and accepting a deviation make a new version.
- A new version overtakes a comparison and an approval: the topic shows that it has changed since. White space, an `editorial` correction and a confirmed assumption do not.
- Versions belong to the number. They stay when the file is renamed or deleted, and a file with that number continues them. A deleted project gets them back when it is restored; a new project starts without any.

The file stays the source. FlowBoard keeps the earlier texts in its database, and if they cannot be reached, topics are read without a version, with a notice.

## Limits

A topic is meant to be short. These bounds keep a very large or unusual file from stalling FlowBoard; the text is delivered with a notice wherever it says so.

| What | Bound | Beyond it |
|---|---|---|
| Writing through the API | 100 KB | Refused. Larger files that were written otherwise are read as described here. |
| File size | 5 MB | The file is not read: no text, with a notice. |
| Interpreting | 512 KB, a few seconds and a bounded amount of memory | Text only, with a notice: the title comes from the file name, there is no goal, element, question or assumption, and links into this topic lead to the whole topic, with a notice. |
| Elements | 5000 per topic | The first ones are interpreted, with a notice. |
| Relations, references and assumptions | 10000 per topic | The first ones are interpreted, with a notice. |
| Images named for a question or an assumption | 12 each, and 16 KB of paths and titles per topic, without paths of over 1024 characters | The number of the others is given. |
| Notices | 100 per topic | The number of the others is given. |
| Listing all topics | about 8 seconds per request | The remaining topics are listed by number and file, with a notice; a later request continues. |
