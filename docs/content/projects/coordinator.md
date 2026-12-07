---
title: Work with the coordinator
description: The coordinator is the one agent you talk to in each project. Ask for work in plain words; it starts the right threads and keeps you posted.
---

Every project has its own coordinator. It lives in the chat on the right of the project's **Overview**. It reads the project's description, rules and open threads before it answers, so you don't need to repeat yourself.

![The coordinator chat: your requests, its replies, and links to the threads it started.](/docs/img/coordinator-chat.webp "Each reply links to the threads it started or is talking about. The dot shows each thread's status.")

## Ask for work

Type in the box at the bottom of the chat and press {kbd:Enter} to send. Press {kbd:Shift+Enter} for a new line.

Write as you would to a person on your team. One message can ask for several things:

> Let's get scenes 3 to 6 moving. Narration for 4 to 6, keyframes for the cave at dawn, and a soundscape that follows the script. Keep faces hidden.

The coordinator splits that into jobs, starts one thread for each with the agent that fits, and replies with links to them. Each new thread starts **Queued**. Open it and choose **Run** to have the agent do a pass of the work.

### Suggestions

Above the box, Noor suggests a few common asks, such as **What needs me right now?** or **Make keyframes for scene 3**. Click one to send it.

## What the coordinator can do

| Ask | What happens |
| --- | --- |
| New work, like "draft the narration for scene 2" | Starts a thread with the right agent, or several threads for several jobs. |
| A follow-up on work already under way | Sends it to the open thread doing that work instead of starting a new one. |
| "What needs me right now?" | Lists the threads waiting on you and why. |
| "Which recitation lines need a recording?" | Lists the recitation lines with no recording yet. |
| Something the project's rules don't allow | Says no and explains which rule stops it, for example when music is off for this project. |

The project rules always decide what may start. For example, if music is set to **None**, the coordinator won't start a Composer thread.

> [!RULE] The coordinator never makes recitation
> If you ask for recitation audio, the coordinator explains that AI never generates it and tells you which lines still need a recording you make or import. See [Recitation recordings](/docs/sound/recitation/).

## With a model, or in offline mode

The chat header shows how the coordinator is working:

- **With a model connected** (Claude Code, Claude, ChatGPT or OpenAI), it shows that model's name. The coordinator understands your request, answers in its own words and picks the threads to start. Writing threads, such as scripts and revisions, produce real drafts.
- **Offline mode** means no model is connected. The coordinator still works, but simply: it matches words in your message to the right kind of work ("keyframes" goes to the Storyboard artist, "ambience" to the Sound designer, and so on) and writing threads produce placeholder text. Click **Offline mode** to go to Settings and connect a model.

See [Connect a model](/docs/accounts/overview/).

## Start a thread yourself

When you know exactly what you want, skip the chat: press {kbd:C} or choose {icon:square-pen} **New thread** in the sidebar. See [Start a thread by hand](/docs/projects/threads/#start-a-thread-by-hand).

## Memory and the coordinator

Only the coordinator writes to project memory, and only after a person approves. When it updates a file, its message links to the file. You can open and edit memory yourself at any time on the **Memory** tab. See [Project memory](/docs/projects/memory/).

## Tips for good results

- **Be specific about scope.** "Keyframes for scene 3" works better than "do the pictures".
- **Say what done looks like.** "Under a minute", "two candidates per shot", "no dialogue".
- **Keep lasting notes in memory.** Style notes, names and things never to change belong in the project's memory files. From the first release, every thread reads them before it starts. Until then, repeat must-follow notes in the thread's brief.
- **Use follow-ups.** If a thread is close but not right, reply in that thread or ask the coordinator to change it. The work stays in one place.
