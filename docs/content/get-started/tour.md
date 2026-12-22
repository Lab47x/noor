---
title: A tour of the window
description: What each part of the Noor window is for, and the fastest ways to get around.
---

Noor's window has two parts. The **sidebar** on the left takes you anywhere in the workspace. The **main area** on the right shows what you opened. Most pages have a header with where you are on the left and actions on the right.

![The Noor window: the sidebar on the left, a project's Overview in the middle and the coordinator chat on the right.](/docs/img/project-overview.webp "A project's Overview, with the coordinator chat on the right.")

## The sidebar

From top to bottom:

| Part | What it does |
| --- | --- |
| **Workspace name** | Click it to switch to another workspace. |
| {icon:search} **Search and commands** | Opens the command menu ({kbd:Mod+K}). |
| {icon:square-pen} **New thread** | Starts a thread by hand ({kbd:C}). |
| **Inbox** | Everything that needs you. The number is how many threads are waiting on you. |
| **Running** | Every open thread in every project. The number is how many are working. |
| **Workspace** | Projects, Scripts, Characters, Image generation, Video generation, Audio, Agents and Rules. These are shared by every project in the workspace. |
| **Projects** | Each project in the workspace. A blue dot means agents are working in it. The open project shows its tabs underneath: Threads, Script, Storyboard, Memory and Rules. |
| **Spend** | How much the workspace has spent on your own API keys this month, against its monthly budget. Click it to open **Settings › Budget**. |
| {icon:settings} {icon:keyboard} {icon:sun} | Settings ({kbd:Mod+,}), keyboard shortcuts ({kbd:?}) and switching between the dark and light themes. |
| {icon:panel-left} **Hide sidebar** | Gives the main area the whole window ({kbd:[} or {kbd:Mod+\\}). Press it again to bring the sidebar back. |

## Inbox

The Inbox is where to start each day. It lists every thread that needs a person: threads **waiting on you**, threads **ready for review**, and threads that **failed**. Select a row to see it on the right. You can answer a decision card right there, or choose **Open thread** to see everything.

![The Inbox with a thread selected, showing two decision cards on the right.](/docs/img/inbox.webp "Answer decisions without leaving the Inbox.")

When nothing needs you, the Inbox says so.

## Running

**Running** shows every open thread across all your projects. Switch between **List** and **Board** at the top. The board has one column per status, so you can see at a glance what's working, what's waiting on you and what's ready for review.

![The Running page as a list of threads grouped by status.](/docs/img/running.webp)

## Projects and project tabs

**Projects** lists every project in the workspace with its status, mode, rule preset, length, languages, threads, lead, target date and spend. Click one to open it. Each project has six tabs:

| Tab | What's there |
| --- | --- |
| **Overview** | The project's details, what's blocking the render, open threads, cast, memory files and the coordinator chat. |
| **Threads** | Every thread in the project, as a list or a board. |
| **Script** | The scenes and lines, with recordings and voices. |
| **Storyboard** | Every shot and its keyframe. |
| **Memory** | The project's notes: style, characters, sources and decisions. |
| **Rules** | This project's preset and overrides. |

The **Render** button sits at the top right of the Overview, Script and Storyboard tabs.

## The command menu

Press {kbd:Mod+K} anywhere to open the command menu. Type to search threads, projects and characters, or pick an action: start a thread, ask the coordinator, switch theme, go to a page or switch workspace. Use {kbd:Up} {kbd:Down} to move and {kbd:Enter} to run.

![The command menu with actions, pages and projects.](/docs/img/command-menu.webp)

## Getting around with the keyboard

Noor is built to be used from the keyboard:

- **Go to a page:** press {kbd:G}, then a letter. {kbd:G} then {kbd:I} opens the Inbox, {kbd:G} then {kbd:P} opens Projects, and so on.
- **Move in a list:** {kbd:J} and {kbd:K} (or the arrow keys) move the selection, {kbd:Enter} opens it.
- **Go back:** {kbd:Esc} goes up one level, for example from a thread to its project.

Single letters only work when you aren't typing in a box. See every shortcut in [Keyboard shortcuts](/docs/reference/keyboard-shortcuts/), or press {kbd:?} in the app.

## Light and dark

Noor starts in the dark theme. Choose {icon:sun} at the bottom of the sidebar, or **Switch to light theme** in the command menu, to change it. Noor remembers your choice, and on a Mac the window's title bar follows it.

## The Mac menu bar

On a Mac, Noor has a full menu bar. **Noor › Settings…** opens Settings, **File › New Thread** starts a thread, **View** has **Command Menu** and **Toggle Sidebar**, and **Help › Keyboard Shortcuts** lists every shortcut. On Windows the window has no menu bar; use the sidebar, the command menu and the shortcuts instead.
