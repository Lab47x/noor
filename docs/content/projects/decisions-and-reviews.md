---
title: Decisions and reviews
description: Agents propose and you decide. Answer decision cards, approve finished work or ask for changes, and pass the approval gates your project uses.
---

## Decision cards

When an agent needs a choice from you, it asks with a **decision card**: a question, two to four options, and what happens with each. The option the agent recommends is marked **Recommended**.

![A decision card asking whether to lock the script, with Lock the script recommended.](/docs/img/decision-card.webp "A gate decision. The lock icon marks the questions that are approval gates.")

To answer, click the option you want. You can answer in the thread, or straight from the [Inbox](/docs/get-started/tour/#inbox) without opening the thread.

When you answer:

- the card shows your choice and who made it,
- the coordinator adds the decision to the project's `decisions.md`, with the date and your name,
- when no questions are left, the thread moves on: it resolves, or goes back to work if you chose to revise or retry.

> [!NOTE] Only a person can answer
> Decision cards accept an answer only from a person using Noor. An agent can't answer one, and an agent passing on someone's approval doesn't count.

## Approve work or ask for changes

When an agent finishes, its thread moves to {state:review} and appears in your Inbox. At the bottom of the thread:

- **Approve** accepts the work and resolves the thread.
- **Ask for changes** opens a box where you say what should change. The note goes to the agent in the same thread, and the thread goes back in the queue.

If the thread still has open questions, answer those first. **Approve** stays greyed out until you do.

For storyboard threads, pick a keyframe for each shot in the **Storyboard** tab first, then approve the thread. See [Storyboard](/docs/projects/storyboard/).

## Approval gates

Gates are the big checkpoints in a project. Work doesn't move past a gate until a person approves it. Each project chooses which gates it uses, on its **Rules** tab:

| Gate | What you approve | What waits for it |
| --- | --- | --- |
| **Sources** | The sources the script rests on. Only available when source review is on. | The script. |
| **Script lock** | The final script. Locking it fixes the scenes and lines. | Voices, storyboard and everything after. |
| **Cast and style** | Character sheets, locations and the visual style. | Keyframes. |
| **Board approval** | The storyboard: a keyframe for every shot. | Motion and the edit. |
| **Final review** | The finished cut. | Delivery. |

A gate question shows a {icon:lock} **Gate** label on its decision card.

### Lock the script

When you approve a **Script lock** decision, Noor locks the project's script. The Script tab then shows **Locked**, with who locked it and when. Voice and storyboard work uses the locked version.

## Source review

Some stories rest on sources: a documentary on interviews and records, or a retelling on a text. When a project turns **source review** on, the **Researcher** checks every line, prompt and caption against your approved sources. It never settles its own doubts. Anything it's unsure about comes to you as a decision card.

The project names who approves sources, for example you, an editor or a scholar. Turn it on and add approvers on the project's **Rules** tab. See [Rule settings](/docs/reference/rule-settings/#source-review).

## See past decisions

Open the project's **Memory** tab and choose `decisions.md`. Each line has the date, the question, the answer and who chose it.
