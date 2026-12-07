---
title: Rule settings
description: Every content rule a preset or a project can set, what each choice does, and how project overrides work.
---

Rules live in **presets** on the workspace's [Rules](/docs/workspace/rules/) page. Each project follows one preset and can change single rules on its own **Rules** tab. This page lists every setting.

## Preset

The preset a project follows. Pick it when you [create the project](/docs/projects/create/), or change it later on the project's **Rules** tab. Changing the preset keeps the project's overrides.

New workspaces come with three presets: **Open fiction**, **Documentary** and **Narrated Quran story**. One preset is the workspace's default for new projects.

## Depiction

How characters may be shown in pictures. Depiction is set on each [character](/docs/workspace/characters/), and the preset says what new characters start with.

| Choice | Meaning |
| --- | --- |
| **Shown in full** | The character appears normally, face included. |
| **No face** | Never the face: from behind, hooded, at a distance or out of focus. |
| **Light only** | No figure at all. Their presence is shown only as light. |
| **Silhouette** | Only a dark outline against light. |
| **Never shown** | The character never appears in a picture. They may be heard or mentioned. |

A preset can also carry **depiction notes**, short rules such as "Real people only from licensed footage or stills". Agents read them with every picture they make.

## Music

| Choice | What happens |
| --- | --- |
| **None** | No music. Voice and ambience only. Music jobs are refused. |
| **Imported tracks only** | Only tracks you import, such as vocal-only nasheeds. Nothing is generated. When you import a track you add a credit and confirm you have the right to use it. |
| **Generated** | The Composer may generate music for the project. |

See [Music](/docs/sound/music/).

## Source review

| Choice | What happens |
| --- | --- |
| **On** | The Researcher checks every line, prompt and caption against the approved sources, and raises anything it's unsure of as a question. The **Sources** gate becomes available. |
| **Off** | The Researcher doesn't run, and scripts go straight to you. |

When source review is on, add **approvers**: the people who approve sources, by name and role, for example "Amina, scholar". A project can have up to 10 approvers. Noor records who approved what in the project's `decisions.md`.

## Approval gates

Gates are checkpoints where a person must approve before work moves on. Turn each one on or off:

| Gate | What a person approves |
| --- | --- |
| **Sources** | The sources the script rests on. Needs source review on. |
| **Script lock** | The final script. Approving it locks the script. |
| **Cast and style** | Character sheets, locations and the visual style. |
| **Board approval** | The storyboard, with a keyframe for every shot. |
| **Final review** | The finished cut. |

See [Decisions and reviews](/docs/projects/decisions-and-reviews/#approval-gates).

## Narration only

| Choice | What happens |
| --- | --- |
| **On** | A narrator tells everything. Nobody speaks on screen, and the Screenwriter writes narration rather than dialogue. |
| **Off** | Characters may speak their own lines, voiced as dialogue. |

## Lip sync

| Choice | What happens |
| --- | --- |
| **On** | Speaking characters get lip sync in animation. {soon} |
| **Off** | No lip sync. |

Lip sync only matters for animated projects, which are [coming soon](/docs/help/coming-soon/). Still-image stories aren't affected by it.

## Recitation

Recitation isn't a setting. It's the one **platform rule**, the same in every workspace and project:

> [!RULE] AI never generates recitation
> Recitation lines take only a recording a person makes in Noor or imports. Agents may notice a missing recording and ask for it. A missing recording blocks the render.

The project's **Rules** tab shows how many recitation lines still need a recording, with a button to go and add them. See [Recitation recordings](/docs/sound/recitation/).

## Project overrides

A project follows its preset, except for the rules it **overrides**.

- **To override a rule,** change it on the project's **Rules** tab. The rule shows an **Override** badge, and the tab's heading counts the overrides.
- **To go back to the preset,** choose the {icon:x} on the **Override** badge. Setting a rule back to the preset's value by hand does the same.
- **Overrides only touch this project.** The preset, and every other project using it, stay the same.

You can override **Music**, **Source review** (with its approvers), **Approval gates**, **Narration only** and **Lip sync**. Depiction is set on each character instead.

On the Rules page, each preset's card lists the projects using it and how many rules each one overrides.

