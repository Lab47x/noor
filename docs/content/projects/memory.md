---
title: Project memory
description: Memory is the project's shared notebook of style, characters, sources and decisions. You can read and edit it any time.
---

## What memory is for

Agents don't remember earlier threads on their own. **Project memory** is the project's shared notebook: a small set of Markdown files with its style, characters, sources, continuity notes and decisions.

> [!SOON] Agents read memory from the first release
> From the first release, every thread reads the project's memory before it starts: `MEMORY.md` first, then the other project files, then the workspace's shared files. Agents read up to about 12,000 characters and note any file left out, so keep files short. An agent whose memory access is set to **None** doesn't read it. The coordinator reads memory when a model is connected, but not in offline mode.
>
> Until then, each thread works from its brief, the project's name and description, its rules and depiction notes, and the list of scenes, so put anything a thread must follow in its brief.

![The Memory tab with the project's files on the left and style.md open on the right.](/docs/img/memory.webp)

A new project starts with `MEMORY.md`, the index. Other files are added as the project grows. A typical project ends up with:

| File | What's in it |
| --- | --- |
| `MEMORY.md` | The index: what each file holds. |
| `rules.md` | The preset and any overrides, in words. |
| `style.md` | The look: palette, light, camera, the style token. |
| `characters/<name>.md` | One file per character: look, clothing, and what must never change. |
| `continuity.md` | What must match from shot to shot. |
| `sources.md` | The sources the script rests on, if the project uses source review. |
| `decisions.md` | Every decision a person made, with the date and who chose. |

## Who writes memory

- **Threads never write memory.**
- **The coordinator writes memory,** and only after a person approves. For example, when you answer a decision card, the coordinator adds the answer to `decisions.md`.
- **You can edit any project file** whenever you like.

The panel at the top of each file says who last wrote it, who approved it and when.

## Edit a memory file

:::steps
### Open the Memory tab

Open the project and choose **Memory**. Pick a file on the left.

### Edit it

Choose **Edit**. The file opens as text. Memory files use Markdown: `#` for headings, `-` for lists, `**bold**` for emphasis.

### Save

Choose **Save**. The panel at the top of the file shows that you changed it last.
:::

## Add a memory file

Choose **New file** under the list of files. Name it with lowercase letters, digits and dashes, ending in `.md`. Use a folder to group files, like `locations/cave.md` or `characters/maren.md`. Then add it to `MEMORY.md` so the index stays complete.

## Workspace files

Files listed under **From the workspace** come from the workspace, not the project. Every project in the workspace shares them. They're read only on the project's Memory tab.

## Good memory habits

- **Keep files short.** A page of crisp notes beats ten pages of history.
- **Write rules as rules.** "The dog is never named" is clearer than a paragraph about why.
- **Put things that never change in the character sheet.** Use the **Never change** list in [Characters](/docs/workspace/characters/) for a character's fixed traits.
