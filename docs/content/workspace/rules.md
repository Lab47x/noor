---
title: Rules and presets
description: Noor has no content rules of its own. You write the rules your agents follow, keep them in presets, and change any of them for a single project.
---

Every creator makes different stories. A documentary needs every claim checked. An original fantasy might allow anything. A retelling of a sacred story might never show certain figures. So Noor has **no content rules of its own**: you set yours, and Noor holds your projects to them.

## The Rules page

Choose **Rules** in the sidebar, or press {kbd:G} then {kbd:U}.

![The Rules page: one card per preset, with the open one showing its written rules and settings.](/docs/img/workspace-rules.webp)

Rules live in **presets**. A preset is a named set of rules that projects follow. A new workspace starts with one, **My rules**, and nothing in it is restricted. The sample workspaces come with a few filled-in presets, so you can see how other studios might set theirs.

Click a preset to open or close it. Under each one you see the projects that use it and how many rules each project overrides.

> [!NOTE] Who can change presets
> Workspace owners and admins can edit presets. Everyone else can read them.

> [!NOTE] Projects from an earlier version of Noor
> Earlier versions had a built-in rule that recitation is always a recording, with silence around it. Presets and projects made then keep both as settings: **Recordings only**, and **Silence around recitation** on. Change them whenever you like. **My rules** becomes the default for new projects, and restricts nothing.

## Write your own rules

Under **Your rules**, write a rule in your own words and choose **Add rule**. For example:

- The lighthouse is always seen from the sea.
- Prophets appear only as light.
- Nothing scary after sunset.

Choose {icon:square-pen} beside a rule to edit it, or {icon:x} to remove it. A preset holds up to 30 rules of up to 300 characters each.

Your written rules go to the coordinator, to the agents that write, and into the prompt for every picture. They're instructions to AI models, which usually follow them but can slip, so check the results as you review. For a limit Noor holds to every time, use the settings below.

## Choose your settings

Below your written rules, each setting has its own choices: **Depiction** for new characters, **Music**, **Recitation**, **Silence around recitation**, **Source review**, **Approval gates**, **Narration only** and **Lip sync**. Changes save as you make them. [Rule settings](/docs/reference/rule-settings/) explains every choice.

## Add, copy and delete presets

- **New preset** makes another set of rules. Start it from **No rules**, or from a copy of a preset you have.
- **Make default** picks the preset new projects start with.
- **Rename** changes a preset's name and description.
- **Delete** removes a preset. You can't delete one that a project still uses, or the last one in the workspace.

## Presets and project overrides

A project follows its preset, and can **override** single rules for itself. For example, a project might switch music to **None** without changing the preset for every other project.

On a project's **Rules** tab, a changed rule shows an **Override** badge. Choose the {icon:x} on the badge to go back to the preset's value. If you set a rule back to the preset's value by hand, the override goes away by itself.

Your written rules count as one rule here: once a project changes them, it keeps its own list and no longer follows changes to the preset's list.

## Where your settings apply

- **The coordinator** won't start work your settings don't allow, and says why.
- **Every AI job** is checked before it reaches a provider. A music job in a project with music off is refused, for example.
- **Pictures** are drawn with each character's depiction, and the Continuity reviewer checks them against it.
- **Gates** hold work until a person approves.
