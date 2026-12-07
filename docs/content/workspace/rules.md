---
title: Rules and presets
description: Rules decide what agents may show, play and generate. A workspace keeps presets of rules; each project picks one and can change single rules for itself.
---

Every creator makes different stories. A documentary needs every claim checked. An original fantasy might allow anything. A retelling of a sacred story might never show certain figures. So in Noor, content rules are **settings** that you choose, not choices the app makes for you.

## The Rules page

Choose **Rules** in the sidebar, or press {kbd:G} then {kbd:U}.

![The Rules page: the platform rule at the top, then one card per preset.](/docs/img/workspace-rules.webp)

At the top is the one rule that isn't a setting. Below it, each **preset** in the workspace has a card showing:

- **Depiction:** the default for new characters, and any notes.
- **Music:** None, Imported tracks only, or Generated.
- **Source review:** on or off, and who approves sources.
- **Gates:** the approval gates projects using it start with.
- **Voices:** narration only, or characters speak, and whether lip sync is on.
- **Recitation:** always recordings only.
- **Used by:** the projects using the preset, with how many rules each overrides. Click a project to open its rules.

## The built-in presets

New workspaces start with three presets. They're examples to start from, not recommendations for everyone.

| Preset | Made for | Rules |
| --- | --- | --- |
| **Open fiction** | Original stories. Everything is allowed unless you add a rule. | Full depiction, generated music allowed, no source review, gates for script lock, cast and style, and final review. Characters speak, with lip sync. |
| **Documentary** | Narrator-led factual stories. Every claim is checked against sources before the script locks. | Full depiction (real people only from licensed footage or stills), imported music only, source review on, gates for sources, script lock and final review. Narration only. |
| **Narrated Quran story** | A narrator-led retelling with reviewed sources. | No face by default, with notes for who appears only as light or is never shown. No music, source review on, all five gates. Narration only. |

One preset is the workspace **default**. A new project uses it unless you pick another.

## Presets and project overrides

A project follows its preset, and can **override** single rules for itself. For example, a project using **Documentary** might switch music to **None** without changing the preset for every other project.

On a project's **Rules** tab, a changed rule shows an **Override** badge. Choose the {icon:x} on the badge to go back to the preset's value. If you set a rule back to the preset's value by hand, the override goes away by itself.

See every setting in [Rule settings](/docs/reference/rule-settings/).

## The platform rule

> [!RULE] AI never generates recitation
> Recitation lines, such as verses of the Quran, take only a recording a person makes in Noor or imports with a credit. Agents may notice a missing recording and ask for it. The app refuses any generated recitation at every step, and a missing recording blocks the render. This applies in every workspace and project and can't be turned off. See [Recitation recordings](/docs/sound/recitation/).

## Where rules apply

Rules aren't suggestions to the agents. Noor checks them at every step:

- **The coordinator** won't start work the rules don't allow, and says why.
- **Every AI job** passes a policy check before it reaches a provider. A music job in a project with music off is refused, for example.
- **Agents** follow depiction per character, and the Continuity reviewer checks pictures against it.
- **Gates** hold work until a person approves.
