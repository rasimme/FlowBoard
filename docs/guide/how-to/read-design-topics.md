# Read the design of a project

A [design topic](../../concepts/design-topics.md) says what one part of a project should be in the end. Topics are Markdown files; the **Design** tab shows them so that they are easy to read. Next to them, under **Ideas**, is the [canvas](canvas-and-promote.md) for loose notes. A project without topics opens the ideas.

## The list

**Topics** shows a card for each topic with its goal, how many questions are open, and its state:

| State | Meaning |
|---|---|
| Draft | No task refers to the topic yet. |
| Building | Tasks refer to it, and nobody has checked the result against the whole topic yet. |
| Checked | The result was compared with the whole topic as it is now. |
| Changed since last check | The topic was changed after that. |

The state comes from tasks, never from the file. Finished tasks alone do not make a topic checked. Topics that changed since the last check come first.

## The page

The page has a fixed order, whatever the order in the file: Why, Screens, Behavior, Parts, What goes away, Limits, Decisions, Assumptions, Open questions, then sections FlowBoard does not know. What is not written is left out.

- **Decisions** were made by people. **Assumptions** were made by agents to keep going, and nobody has decided them yet.
- Underlined names lead to that part, also in another topic.
- Select an image to see it large. Images from the internet are named, not loaded.
- Markdown files in `context/` open under Files, with a way back. FlowBoard cannot show HTML drafts, `.pen` files and places in the code: copy their path and open them in the program they belong to.
- Below the goal are state, version and the date of the version. **Open file** shows the topic under Files, where you can [edit it](browse-and-edit-files.md#edit).

## Notices

FlowBoard shows a topic also if something in the file is not as the [format](../../reference/design-topics.md) says. **Notices about this file** then names it, with the line: a file that is missing, a section with an unknown name, an image that was replaced. Notices block nothing. A file FlowBoard cannot interpret is shown as plain text, with the reason.

If the file of a topic was deleted, its page offers the last version FlowBoard kept.

## Start a topic

Ask your agent for a design topic. Or write a Markdown file yourself, name it `D-001-name.md` with the next free number, and upload it to `context/` on the Files page.

## See also

- [Design topic format](../../reference/design-topics.md), with a complete example
- [Browse and edit project files](browse-and-edit-files.md)
