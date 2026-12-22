---
title: Rule settings
description: Every rule a preset or a project can set, what each choice does, and how project overrides work.
---

Rules live in **presets** on the workspace's [Rules](/docs/workspace/rules/) page. Each project follows one preset and can change single rules on its own **Rules** tab. This page lists every setting.

## Preset

The preset a project follows. Pick it when you [create the project](/docs/projects/create/), or change it later on the project's **Rules** tab. Changing the preset keeps the project's overrides.

A new workspace has one preset, **My rules**, with nothing restricted. You can add as many as you need. One preset is the workspace's default for new projects.

## Your rules

Rules in your own words, up to 30 in a preset. The coordinator and the agents that write read them, and they go into the prompt for every picture. Voices, sound effects and music don't receive them.

Written rules guide the AI models, which usually follow them but can slip. The settings below that say a job is refused or a render is held are checked by Noor itself, every time.

## Depiction

How characters may be shown in pictures. Depiction is set on each [character](/docs/workspace/characters/), and the preset says what new characters start with.

| Choice | Meaning |
| --- | --- |
| **Shown in full** | The character appears normally, face included. |
| **No face** | Never the face: from behind, hooded, at a distance or out of focus. |
| **Light only** | No figure at all. Their presence is shown only as light. |
| **Silhouette** | Only a dark outline against light. |
| **Never shown** | The character never appears in a picture. They may be heard or mentioned. |

For anything more specific, write it under **Your rules**, for example "Real people only from licensed footage or stills". A rule about one character belongs on that character's sheet.

## Music

| Choice | What happens |
| --- | --- |
| **None** | No music. Voice and ambience only. Music jobs are refused. |
| **Imported tracks only** | Only tracks you import, such as vocal-only nasheeds. Nothing is generated. When you import a track you add a credit and confirm you have the right to use it. |
| **Generated** | The Composer may generate music for the project. |

See [Music](/docs/sound/music/).

## Recitation

Where the sound of a recitation line, such as a verse of the Quran, may come from.

| Choice | What happens |
| --- | --- |
| **AI voice or recordings** | A voice thread voices the line when it has words, or you record or upload it. A line with neither plays as a pause. |
| **Recordings only** | AI never voices recitation. Noor refuses the job, a generated voice made earlier no longer plays, and the render waits until every recitation line has a recording. |

With **Recordings only**, the project's **Rules** tab shows how many lines still need a recording, with a button to go and add them. See [Recitation](/docs/sound/recitation/).

## Silence around recitation

| Choice | What happens |
| --- | --- |
| **On** | Ambience, effects and music fall silent from 0.4 seconds before a recitation until 0.4 seconds after it. |
| **Off** | Ambience and music dip under recitation, as they do under any voice. |

## Source review

| Choice | What happens |
| --- | --- |
| **On** | The Researcher checks every line, prompt and caption against the approved sources, and raises anything it's unsure of as a question. The **Sources** gate becomes available. |
| **Off** | Sources need nobody's approval, and scripts go straight to you. You can still open a **Research** thread. |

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

## Project overrides

A project follows its preset, except for the rules it **overrides**.

- **To override a rule,** change it on the project's **Rules** tab. The rule shows an **Override** badge, and the tab's heading counts the overrides.
- **To go back to the preset,** choose the {icon:x} on the **Override** badge. Setting a rule back to the preset's value by hand does the same.
- **Overrides only touch this project.** The preset, and every other project using it, stay the same.

You can override **Your rules**, **Music**, **Recitation**, **Silence around recitation**, **Source review** (with its approvers), **Approval gates**, **Narration only** and **Lip sync**. Depiction is set on each character instead.

On the [Rules](/docs/workspace/rules/) page, each preset's card lists the projects using it and how many rules each one overrides.

