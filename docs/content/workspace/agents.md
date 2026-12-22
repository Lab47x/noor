---
title: Agents
description: Agents are the specialists on your team. Each one handles one kind of work, follows its own instructions and your project's rules, and reports to the coordinator.
---

## The Agents page

Choose **Agents** in the sidebar, or press {kbd:G} then {kbd:A}.

![The Agents page: every agent with the work it handles, its model, memory access, runs and budget.](/docs/img/agents.webp)

The table shows, for each agent:

- **Handles:** the kind of work it does.
- **Model:** the AI model it writes with.
- **Memory:** whether it reads project memory, or reads and writes it after approval.
- **Runs:** how many threads it has run, and how many are working now.
- **Budget a thread:** the default budget for each thread it runs. You can change it on a thread. See [Budgets](/docs/accounts/budgets/).

Click an agent to see its description, its full **instructions** and the **tools** it may use.

Agents look like rounded squares with two letters, such as **Sw** for the Screenwriter. People are circles.

## The team

| Agent | What it does |
| --- | --- |
| **Coordinator** | Talks with you in the project chat, opens threads, routes follow-ups and keeps project memory. |
| **Researcher** | Runs only when a project turns on source review. Checks every line, prompt and caption against the approved sources, and asks you about anything it's unsure of. |
| **Screenwriter** | Writes the script: scenes and lines, from your brief, the sources and the project instructions. Also does revisions. |
| **Casting director** | Makes character sheets, location references and style frames, always following each character's depiction. |
| **Voice director** | Voices narration and dialogue, times each line, and checks that every recitation line has a recording. |
| **Storyboard artist** | Breaks each scene into shots and draws keyframe candidates using the style and character references. |
| **Continuity reviewer** | Checks keyframes against the depiction rules, the style and the continuity notes. After two failed tries, it asks you. |
| **Sound designer** | Builds the ambience and spot effects to match the script and the timing. |
| **Composer** | Writes or places music, only when the project's music rule allows it. |
| **Localizer** | Translates narration, subtitles and on-screen text, and voices dubbed narration in each language. |
| **Editor** | Assembles the timeline from approved material, mixes it, adds captions and renders. |
| **Animator** | Turns approved keyframes into motion. {soon} |

## Every agent follows the same rules

No agent can step around your project's rules. Every agent's work passes through the same checks: the project's preset and overrides, each character's depiction, the budgets, and the fixed rule that AI never generates recitation.

## Placeholder media

Until you add keys for image and voice providers, the Agents page notes which kinds of media still use placeholders. Agents still run from start to finish, with placeholder pictures and sound. See [Image and voice providers](/docs/accounts/media-providers/).
