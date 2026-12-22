---
title: Threads
description: A thread is one piece of work done by one agent. Its page shows the brief, a checklist, every step the agent took, what it made, and what it needs from you.
---

Every piece of work in a project happens in a thread: "Script draft v2", "Keyframes for scene 3", "Soundscape to match narration v3". Threads have short ids made from the project key and a number, such as `LHK-3`.

## Find threads

- **Inbox** lists threads that need you, across every project.
- **Running** lists every open thread in the workspace.
- A project's **Threads** tab lists every thread in that project, open or resolved.

Switch between **List** and **Board** at the top of Running and the Threads tab. The list groups threads by status. The board shows one column per status.

![A project's threads as a board: Working, Waiting on you, Ready for review, Idle and Resolved.](/docs/img/project-threads.webp)

The bar above the list counts threads in each status.

## The thread page

![A thread that is ready for review.](/docs/img/thread-review.webp "The thread page: the work on the left, its details on the right.")

The middle of the page shows the work:

- **The title,** the status, the agent doing the work, the model it uses, and who started the thread.
- **The brief:** what to make, what to read first, and what done looks like.
- **The checklist:** the agent's plan, with progress.
- **The feed:** everything that happened, in order. You'll see the steps the agent took, its messages to you, warnings, decision cards, and what it made: text drafts, images and sound.
- **Review controls** when the work is ready, and a box to send the agent a message.

The panel on the right shows the thread's **details**:

| Detail | Meaning |
| --- | --- |
| **Status** | Where the thread is. See [Thread statuses](/docs/reference/thread-statuses/). |
| **Agent** and **Model** | Who does the work, and the AI model behind it. |
| **Progress** | How much of the checklist is done. |
| **Cost** | What the thread has spent on your own API keys, out of its budget. Click it to change the budget. |
| **Depends on** | Threads that must be resolved before this one can start. |
| **Blocks** | Threads waiting for this one. |
| **Outputs** | How many files the thread has made. |

## Run, pause and resume

The buttons at the top right of a thread change with its status:

| Button | When you see it | What it does |
| --- | --- | --- |
| {icon:play} **Run** | The thread is queued, working, waiting on you or failed, and has no open questions. | The agent does one pass of the work. |
| {icon:pause} **Pause** | The thread is queued or working. | Stops the thread and marks it **Idle**. |
| {icon:play} **Resume** | The thread is idle. | Puts it back in the queue. |
| {icon:rotate-ccw} **Reopen** | The thread is resolved. | Opens it again for more work. |

A thread that **depends on** other threads shows {state:blocked} until they're resolved. Its page says which threads it waits on.

> [!NOTE] Placeholder pictures and voices
> Until you add keys for image and voice providers, threads that make pictures or sound use placeholders: simple landscapes for images and tone patterns for voices. Everything else, including rules, budgets and reviews, works the same. See [Image and voice providers](/docs/accounts/media-providers/).

## Send a follow-up

Use the box at the bottom of a thread to talk to its agent: add detail, correct something, or ask a question. Press {kbd:Mod+Enter} to send.

Follow-ups stay in the thread. If the thread was ready for review, resolved, idle or failed, a follow-up reopens it so the agent can pick the work up again.

## When a thread needs you

A thread that needs a person moves to {state:input} or {state:review} and shows up in your Inbox:

- **A decision card** asks you to choose between options. See [Decisions and reviews](/docs/projects/decisions-and-reviews/).
- **A recording request** lists recitation lines that need a recording. You can record or upload right in the thread.
- **A flag** is a warning from the agent, such as a picture that breaks a rule.
- **A stop at a budget** keeps what the thread made. Choose **Change the budget**, then **Save and go on**. See [Budgets](/docs/accounts/budgets/).

![A voice thread waiting on two recitation recordings.](/docs/img/thread-waiting.webp "This thread can't time scene 6 until a person records two lines.")

## When a thread fails

A thread fails when the agent can't finish, for example after a picture fails the continuity check twice. The thread shows {state:failed} and the reason. Failed threads are grouped with **Waiting on you**, because a person needs to decide what happens next. You can:

- answer the agent's question if it asked one,
- choose **Retry** to run it again,
- or send a follow-up with new directions.

![A failed thread with the agent's question about what to change.](/docs/img/thread-failed.webp)

## Start a thread by hand

Most threads come from the coordinator. When you know exactly what you want, start one yourself:

:::steps
### Open New thread

Press {kbd:C}, choose {icon:square-pen} in the sidebar, or choose **New thread** in the command menu.

### Describe the work

![The New thread dialog.](/docs/img/new-thread.webp)

- **Project:** where the thread lives. It reads that project's instructions and memory before it starts.
- **Kind of work:** decides which agent does it, for example **Script** for the Screenwriter or **Storyboard** for the Storyboard artist. See [Agents and kinds of work](/docs/reference/agents-and-work/).
- **Title:** a short name, like "Keyframes for scene 4".
- **Brief:** what to make, what to read first, and what done looks like.
- **Waits on:** pick any open threads that must finish first.

### Start it

Choose **Start thread** or press {kbd:Mod+Enter}. The thread starts **Queued**. Choose **Run** in the thread to do a pass.
:::
