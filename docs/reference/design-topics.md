# Design topic format

A design topic is a Markdown file that says what should be true in the end. The [concept](../concepts/design-topics.md) explains why topics exist and what they are not. This page describes the file.

> **State:** this is the agreed format. FlowBoard does not interpret topics yet: today they are project files that people and agents read and write with the file API. What this page says about notices holds from the release that reads topics.

A complete example lies next to this page: [`D-002-loans.md`](design-topic-example/context/D-002-loans.md) uses everything described here, [`D-001-members.md`](design-topic-example/context/D-001-members.md) is a short topic it links to.

## File

`context/D-<number>-<name>.md` in the project directory, directly in `context/`, not in a subdirectory.

- **Number:** at least three digits, unique in the project, never used again. A new topic takes the highest number plus one. `D-` and the number are the id of the topic: `D-002-loans.md` is `D-002`.
- **Name:** for people. Lower-case ASCII letters, digits and hyphens. Renaming the file keeps the topic, as long as the number stays.
- **Text:** UTF-8, read as CommonMark. Headings and list items inside a code block are plain text.

## Structure

```markdown
# <Title>

<Goal: one or two sentences.>

## <Section>

### <Element>

<Text>

- <label>: [<name>](#<element>)
```

- The **title** is the only heading of the first level.
- The **goal** is the text between the title and the first section.
- **Sections** are headings of the second level, **elements** headings of the third level. Deeper headings belong to the text of their element.

Only the title is needed for a valid topic. What is missing is left out: no empty sections, no placeholders.

## Sections

Every section is optional. The names are fixed and English, whatever language the text is in; upper and lower case do not matter. This is the usual order, but the order has no meaning.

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

- An answered question moves to Decisions. So does an assumption once a person confirms it.
- Dates are written `YYYY-MM-DD`. An entry without date or name still counts.
- Assumptions are the one section made of list items. They have no heading and nothing can link to them.
- Only headings under Open questions count as questions. A sentence such as "None at the moment." is plain text.
- Images decide the look, text decides behavior and limits.
- A topic says nothing about progress: no status, no task list, no check marks. That comes from the tasks.

Any other section is kept and shown, with a notice.

## Elements

An element is a third-level heading with everything below it up to the next heading of the first three levels. Its kind follows from the section:

| Section | Kind |
|---|---|
| Screens | `screen` |
| Parts | `part` |
| Decisions | `decision` |
| Open questions | `question` |
| Every other section | `other` |

The id of an element comes from its heading, the way Markdown viewers build anchors: lower case, spaces become hyphens, letters and digits of every language, `-` and `_` stay, everything else is dropped. "Who may extend a loan?" becomes `who-may-extend-a-loan`.

Use every heading only once in a file, the title and the section names included. If one repeats, the later ones get `-1`, `-2` and so on, and a notice.

A new heading is a new id: links to the old one then only reach the topic. Change the links in the same edit, or keep the heading.

## Relations

A relation is a list item inside an element that consists of a label, a colon and one link to an element:

```markdown
- contains: [Tool](#tool)
- belongs to: [Member](D-001#member)
```

- `#tool` is an element of the same topic, `D-001#member` one of another topic in the same project. There are no other forms.
- The label is free. It reads as a sentence from this element to the target: "Loan contains Tool". Common ones are `contains`, `belongs to`, `shows`, `creates` and `concerns`.
- One link per item. For two targets write two items, also with the same label.
- A link inside a sentence, or outside an element, is a link and no relation.

## References

A reference has the same form as a relation, but leads to a file:

```markdown
- file: [loan-list.png](design-assets/D-002/loan-list.png)
```

- The path is relative to the topic, so it starts in `context/`, and must stay there. Write spaces as `%20`.
- PNG, JPEG and WebP are images. Other files, such as an HTML draft, can be referred to but are not displayed.
- Keep the images of a topic in `context/design-assets/D-<number>/`. Never replace an image: a new state gets a new file name, so that older versions of the topic keep theirs.

Places in the code are written as code, not as links, separated by commas:

```markdown
- code: `src/loans/`, `POST /loans`
```

They lie outside the project directory, so nothing checks them. A web address is an ordinary link: it is neither loaded nor checked.

## Notices

Nothing in this format is enforced. A mistake leads to a notice next to the topic, never to a refusal, and the text is always shown. There is a notice for:

- a number used by two files: the first file name in alphabetical order counts, the other one is only named,
- a heading that occurs twice,
- a link to a topic, element or file that does not exist, or to a file outside `context/`,
- an unknown section,
- a missing title, or a file that is empty or not readable as text.
