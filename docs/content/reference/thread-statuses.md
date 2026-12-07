---
title: Thread statuses
description: What each thread status means, how a thread moves between them, and how statuses are grouped in lists.
---

Every thread has one status. Noor always shows it as a small symbol **and** a word, so you never have to tell statuses apart by colour alone.

## The statuses

| Status | What it means | What you can do |
| --- | --- | --- |
| {state:queued|Queued} | The thread is ready for its agent, but hasn't started this pass yet. | Choose **Run** to start it, or **Pause** to set it aside. |
| {state:working|Working} | The agent is doing the work right now. | Watch the feed, or **Pause** it. |
| {state:input|Waiting on you} | The agent asked a question and can't go on until a person answers. | Answer the decision card in the thread. |
| {state:review|Ready for review} | The agent finished. The work waits for a person to check it. | **Approve** it or **Ask for changes**. |
| {state:waiting|Idle} | Someone paused the thread. Nothing happens until it's resumed. | Choose **Resume**. |
| {state:blocked|Blocked} | The thread depends on other threads that aren't resolved yet. | Finish the threads it waits on. Its page lists them. |
| {state:done|Resolved} | The work is approved and finished. | Choose **Reopen** if you want more work on it. |
| {state:failed|Failed} | The agent couldn't finish. The thread says why. | Answer its question, send a follow-up with new directions, or **Run** it again. |

**Blocked** isn't a separate step that the agent sets. A queued or idle thread shows as blocked while any thread it depends on isn't resolved, and goes back to its real status when they are.

## How a thread moves

1. A new thread starts {state:queued|Queued}.
2. When you choose **Run**, it becomes {state:working|Working}. Threads only run when a person runs them.
3. When the agent finishes its pass, the thread becomes:
   - {state:review|Ready for review} when the work is done,
   - {state:input|Waiting on you} when the agent needs an answer first, or
   - {state:failed|Failed} when it can't go on.
4. When you answer, approve or ask for changes, the thread moves on.

## What each action does

| Action | From | To |
| --- | --- | --- |
| **Run** | Queued, Working, Waiting on you (with no open questions) or Failed | Working, then wherever the agent ends up |
| **Pause** | Queued or Working | Idle |
| **Resume** | Idle | Queued |
| **Approve** | Ready for review, with no open questions | Resolved |
| **Ask for changes** | Ready for review | Queued, with your note in the feed |
| **Reopen** | Resolved | Queued |
| **Send a follow-up** | Ready for review, Resolved, Idle or Failed | Queued |

You can't approve a thread while it has an unanswered decision card. Answer the questions first.

## Groups in lists

The **Running** page and a project's thread list group threads by what they need:

| Group | Statuses in it |
| --- | --- |
| **Working** | Working and Queued |
| **Waiting on you** | Waiting on you and Failed |
| **Ready for review** | Ready for review |
| **Idle** | Idle |
| **Resolved** | Resolved |

Failed threads sit under **Waiting on you**, because a person decides what happens next. The **Inbox** gathers every thread in the workspace that is waiting on you, ready for review or failed, plus any thread with an unanswered question.

## Project stages

Projects have their own stage, separate from thread statuses, shown on the Projects page: **Planning**, **Scripting**, **Storyboarding**, **Production**, **Assembly** and **Delivered**.
