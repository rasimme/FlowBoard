# Browse and edit project files

The Files page lets you read and edit a project's knowledge without dropping to a shell.

## Browse

The file tree shows the project's canonical knowledge Markdown by default — `PROJECT.md`, `SESSIONS.md`, `DECISIONS.md`, plus one-level `specs/*.md`, `context/*.md` and `design/*.md` files. Select a file to preview it (Markdown is rendered). The view auto-refreshes; if a file changed underneath you while editing, a banner says so, see [below](#if-somebody-else-changed-the-file).

### Show hidden / operational files

Operational files (JSON, `.bak-*` backups, migration leftovers, custom root Markdown, and nested archives) are **hidden by default** so the tree stays readable and focused on the knowledge layer. Use the **Show hidden** toggle to reveal them — handy when you're inspecting state or opening older custom `.md` files, but you usually don't need it.

### Images of design topics

PNG, JPEG and WebP images that a [design topic](../../concepts/design-topics.md) refers to are listed in the tree too. Select one, or its link in the topic, to see it. They are shown, not edited: a new state of an image gets a new file name. An image over 5 MB is listed with a notice instead. Images on the internet are never loaded by a preview.

## Edit

The built-in CodeMirror editor opens on a file's preview. A few rules:

- **Only `context/`, `design/` and `specs/` are editable.** Writing elsewhere (e.g. `PROJECT.md`) is rejected — those files are owned by their conventions.
- **Save** with `Cmd/Ctrl+S`, cancel with `Esc`. If you changed something, FlowBoard asks before it discards it. You can also download a file.
- **Spec files are not hand-written** — they're created by the Specify flow / the API (`POST /api/projects/:name/specs/:taskId`), which names and links them. Edit an existing spec's prose freely; just don't create specs by hand.

### Text you have not saved

You can leave the editor at any time: open another file, page or project, go back in the browser, or load the page again. Your text stays with its file, and is in the editor again when you open that. A dot in the file tree marks each file with such a text, also if the file was deleted meanwhile. **Save** writes it, **Cancel** and then **Discard** gives it up.

It is kept in this browser tab only. If you close the tab, it is gone; the browser asks before that, and also before it loads the page again, once you have clicked or typed anything on the page. If the file has changed in between, see [below](#if-somebody-else-changed-the-file).

### Only wording: correct the language of a design topic

A change of a [design topic](read-design-topics.md) is a new version: a topic that was checked says that it has changed since, and tasks show the difference. For a typing error or a clearer sentence that is too much. Tick **Only wording** above the editor before you save. The text of the current version is replaced then, so nobody is told of a change. It is off each time you open the editor. If the meaning changes, leave it off: an agent at work would not learn of it.

It replaces only the version you started from, too.

If FlowBoard's answer cannot be read, for example because a proxy in between fails, the editor says that it is not known whether your text was saved. This goes for every file, with **Only wording** or without. Your text stays, and you can go on typing. Save again: if the text was saved already, FlowBoard recognizes it as yours and writes nothing twice. The message stays until FlowBoard has given a clear answer.

### If somebody else changed the file

Agents and other programs write the same files. **Save** only replaces the version you started from. If the file is another one by now, nothing is written and your text stays in the editor. The banner offers:

- **Copy my text**, for example to load the file and put your change in again.
- **Discard my text, load the file** shows what is in the file now.
- **Overwrite with my text** replaces the other change. If the file changes once more before that, you are asked again.

If the file was deleted, **Save as a new file** writes your text again. Cancelling (`Esc`), once you confirm it, drops your text and shows the file as it is now.

## Add files

Create a new `.md` file or drag-and-drop uploads into `context/` from the Files page. The file of a [design topic](read-design-topics.md#start-a-topic) is recognized by its name, `D-<number>-<name>.md`, and goes to `design/`.

## See also

- [Read the design of a project](read-design-topics.md)
- [Brainstorm on the canvas](canvas-and-promote.md)
- [Manage projects](manage-projects.md)
