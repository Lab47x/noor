---
title: How Noor works
description: A short guide to the ideas behind Noor. Once these click, the rest of the app makes sense.
---

Noor works like a small studio. You're the director. A **coordinator** takes your requests and hands each job to a specialist **agent**. Each job runs in its own **thread**, where you can watch it, steer it and approve it. Nothing important happens without you.

## Workspaces and projects

A **workspace** holds everything you share between stories: characters, visual styles, voices, agents and rule presets. Most people have one workspace. You might keep a second for a client or a different series.

A **project** is one story: a film, an episode or a short. Each project has:

- its own **coordinator chat**, where you ask for work,
- its own **threads**, one per piece of work,
- a **script**, a **storyboard** and the finished **render**,
- its own **memory**: shared notes on style, characters, sources and decisions,
- **rules** taken from a preset, which you can change for this project only.

Read more: [Workspaces](/docs/workspace/overview/) and [Create a project](/docs/projects/create/).

## The coordinator

The coordinator is the one agent you talk to. You tell it what you want in plain words, and it:

1. answers you in the project chat,
2. breaks the request into jobs and starts a thread for each, with the agent that fits,
3. sends follow-ups to the thread already doing that work, instead of starting a new one,
4. keeps the project memory up to date, after you approve.

You can also start a thread yourself with **New thread** ({kbd:C}) when you know exactly what you want. Read more: [Work with the coordinator](/docs/projects/coordinator/).

## Threads and agents

A **thread** is one job: "Script draft v2", "Keyframes for scene 3", "Soundscape to match the narration". Each thread has one **agent** doing the work, a brief, a checklist, a budget and a feed of everything that happened.

Each agent is a specialist: the **Screenwriter** writes, the **Storyboard artist** draws keyframes, the **Voice director** voices narration, the **Sound designer** builds ambience and effects, the **Editor** assembles the cut, and so on. See the full list in [Agents](/docs/workspace/agents/).

Every thread has a **status** that tells you whether it needs you:

| Status | What it means |
| --- | --- |
| {state:working} | An agent is doing the work. |
| {state:input} | The agent asked you something or needs a recording. |
| {state:review} | The work is done and waits for your approval. |
| {state:done} | Approved and finished. |

The [Inbox](/docs/get-started/tour/#inbox) collects every thread that needs you. See all statuses in [Thread statuses](/docs/reference/thread-statuses/).

## You approve, agents propose

Agents never decide for you. When they need a choice, they ask with a **decision card**: a question, two to four options, and the one they recommend. Only a person can answer. An agent passing on someone's approval doesn't count.

**Approval gates** are the big checkpoints, such as locking the script or approving the storyboard. Work doesn't move past a gate until a person approves it. Every answer is written to the project's `decisions.md` so you can see later who chose what, and when. Read more: [Decisions and reviews](/docs/projects/decisions-and-reviews/).

## Memory

Project memory is a set of short Markdown files, such as `style.md`, `characters/maren.md` and `decisions.md`. They keep the project consistent: the same faces, the same style, the same facts. Every thread reads them before it starts.

Threads never write memory. They report back, and the coordinator updates memory after you approve. You can edit any project file yourself. Read more: [Project memory](/docs/projects/memory/).

## Rules

Each creator makes different stories, so Noor's content rules are **settings**, not fixed choices:

- **Depiction:** how each character may be shown: in full, with no face, only as light, as a silhouette, or never.
- **Music:** none, only tracks you import, or generated.
- **Source review:** whether a Researcher checks the script against your sources, and who approves them.
- **Approval gates:** which checkpoints need a person.
- **Narration only** and **lip sync.**

A workspace keeps **presets** of these rules. Each project picks one and can override single rules. Read more: [Rules and presets](/docs/workspace/rules/).

> [!RULE] One rule that is not a setting
> AI never generates Quran recitation, in any project. Recitation lines take only a recording a person makes in Noor or imports. Agents may notice that a recording is missing and ask for it, but they can't make one, and a missing recording stops the render. See [Recitation recordings](/docs/sound/recitation/).

## What a finished story is made of

Today, a story in Noor is made from:

- **Pictures:** a still image for every shot, each held for a few seconds with a slow camera move.
- **Narration:** a narrator's voice, one line at a time. The narration sets the timing for everything else.
- **Scene sound:** a background bed for each scene, such as a café's murmur, plus spot effects like a cup on a saucer or a door bell.
- **Music,** only if the project allows it.
- **Recitation,** only from recordings a person adds.

Animated video is {soon}. See [Coming soon](/docs/help/coming-soon/).

## Budgets

Noor uses your own accounts and never bills you. Writing through your Claude or ChatGPT plan is covered by that plan. Pictures and sound, and writing with an API key, cost a little money, paid to the company that makes them. A budget is the most Noor may spend that way:

- each **thread** can have a budget, shown next to its cost,
- each **project** can have a budget, shown on its Overview,
- each **workspace** has a monthly budget, shown at the bottom of the sidebar.

Before every paid job, Noor works out the most it can cost. If that would pass any of the three, the job doesn't run: the thread stops, keeps what it made and asks you. Read more: [Budgets](/docs/accounts/budgets/).
