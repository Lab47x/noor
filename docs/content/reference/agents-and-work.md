---
title: Agents and kinds of work
description: Which agent handles each kind of work you can pick in New thread, what it makes, and what it's allowed to do.
---

When you [start a thread by hand](/docs/projects/threads/#start-a-thread-by-hand), the **Kind of work** you pick decides which agent does it. The coordinator makes the same choice when it opens threads for you.

## Kinds of work

| Kind of work | Agent | What the thread makes |
| --- | --- | --- |
| **Research and sources** | Researcher | Checks each line, prompt and caption against the approved sources and raises anything unsure as a question. Only runs when the project's source review is on. |
| **Script** | Screenwriter | Scenes and lines, each line marked with the source it rests on. |
| **Revision** | Screenwriter | Changes to an existing script, from your notes. |
| **Cast and style** | Casting director | Character sheets, location references and style frames, following each character's depiction. |
| **Voice** | Voice director | Voiced narration and dialogue with timings, and a list of recitation lines still waiting for a recording. |
| **Storyboard** | Storyboard artist | Shots for a scene, each with a camera move, a length and keyframe candidates to pick from. |
| **Continuity review** | Continuity reviewer | A check of keyframes against depiction, style and continuity notes. After two failed tries, it asks you. |
| **Sound design** | Sound designer | Ambience for each scene and effects for sound cues. |
| **Music** | Composer | Music placed or written, only as far as the project's music rule allows. |
| **Localization** | Localizer | Translated narration, subtitles and on-screen text, and dubbed narration per language. |
| **Edit and render** | Editor | The assembled timeline, the mix, captions and the render. |
| **Motion** {soon} | Animator | Camera moves and motion from approved keyframes. |
| **Animation** {soon} | Animator | Animated shots from approved keyframes. |
| **General** | Coordinator | Anything that doesn't fit the others. |

## What agents can and can't do

Each agent only has the tools its work needs. For example, the Screenwriter can write scripts but can't make images, and the Continuity reviewer can inspect pictures but can't change them. Open an agent on the [Agents](/docs/workspace/agents/) page to see its full instructions and tools.

| Agent | Can | Memory |
| --- | --- | --- |
| **Coordinator** | Open threads, message threads, ask you questions, read and write project memory. | Reads and writes |
| **Researcher** | Read sources and memory, comment on the script, ask you questions. | Reads |
| **Screenwriter** | Read sources and memory, write the script. | Reads |
| **Casting director** | Make images, save references, read memory. | Reads |
| **Voice director** | Voice lines, time them, read memory, ask you questions. | Reads |
| **Storyboard artist** | Write the storyboard, make images, read references. | Reads |
| **Continuity reviewer** | Inspect images, read memory, ask you questions. | Reads |
| **Sound designer** | Make sound effects and ambience, read memory. | Reads |
| **Composer** | Make music, read memory. | Reads |
| **Localizer** | Translate, voice lines, read memory. | Reads |
| **Editor** | Build the timeline, render, read memory. | Reads |
| **Animator** {soon} | Make video from approved keyframes, read references. | Reads |

The **Memory** column is what each agent is allowed to do with project memory. Agents with read access read the project's memory before each thread. Only the coordinator writes to project memory, and only after a person approves. See [Project memory](/docs/projects/memory/).

## Rules every agent follows

- **Project rules:** depiction, music, source review, gates, narration only and lip sync. See [Rule settings](/docs/reference/rule-settings/).
- **Budgets:** a paid job that would go over the thread's, the project's or the month's budget doesn't run, and the thread stops and asks you. Work your Claude or ChatGPT plan covers never counts.
- **Recitation:** no agent can make recitation audio. The Voice director only lists recitation lines that still need a recording and asks a person for them.
