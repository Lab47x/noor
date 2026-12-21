---
title: Script
description: The Script tab shows the project's working script, scene by scene and line by line, with which lines are voiced and which still need a recording.
---

## Read the script

Open a project and choose the **Script** tab.

![The Script tab, with scenes, narration lines and recitation lines.](/docs/img/script-recitation.webp "Lines marked Recording needed wait for a person to record or upload them.")

The bar at the top shows:

- the script's state: **Draft**, **In review** or **Locked**,
- its title and version, such as `Narration v3 · v3`,
- the sources it rests on and its language,
- for projects with recitation, how many recitation lines have a voice or a recording.

On the right, it says who locked the script and when, or that a person locks it through the script-lock gate.

Below, the script reads top to bottom. Each **scene** has a number, a title, how long it plays (from the voiced lines, or an estimate until a line is voiced, the same as **Play**), a heading line such as `EXT. MOUNTAIN PATH — NIGHT`, and a one-line summary.

## Kinds of line

Each line in a scene has a kind. Noor shows each kind differently:

| Kind | Looks like | Notes |
| --- | --- | --- |
| **Narration** | Plain text in the story typeface. | Spoken by the narrator. Hover a line to see its direction, such as "Calm, measured." |
| **Dialogue** | The speaker's name in capitals, then the line. | Only when the project allows characters to speak. See [Narration only](/docs/reference/rule-settings/#narration-only). |
| **Recitation** | A box with the verse reference, and the words if you add them. | Recorded, imported or voiced by AI, as the project's **Recitation** rule allows. |
| **Sound cue** | {icon:audio-lines} and a description, like "Footsteps on loose gravel". | Tells the Sound designer what to place, and where. |
| **Music cue** | {icon:music} and a description, like "Low strings enter under the wind". | Only used if the project's music rule allows music. |
| **On-screen text** | "On screen:" and the text. | Titles, captions or signs shown in the picture. |

A line's **source** reference, if it has one, appears after the line in small type. When a line has been voiced, a {icon:volume-2} speaker and its length appear after it.

![A script with dialogue, a music cue and a sound cue.](/docs/img/script-dialogue.webp "A fiction script: dialogue lines with speakers, a music cue and a sound cue.")

## Record or upload a recitation

Every recitation line without sound has **Record** and **Upload** buttons. It shows **No voice yet**, or **Recording needed** when the project's rules take recordings only. See [Recitation](/docs/sound/recitation/) for the full steps.

## Script versions and locking

Each time the Screenwriter writes a new draft, it becomes a new version. The project uses its newest version as the **working script**; older ones are marked superseded. You can see every project's scripts, with their versions and states, on the workspace **Scripts** page ({kbd:G} then {kbd:S}).

When the project uses the **Script lock** gate, the script stays open for changes until a person approves the lock. After that, voice and storyboard work uses the locked version. See [Lock the script](/docs/projects/decisions-and-reviews/#lock-the-script).

## Write or paste your own script

A new project's **Script** tab starts with **Write or paste the script**.

:::steps
### Paste or type the script

Write in the box, or paste a script you already have. Open **How Noor reads a script** for a summary of the layout below.

![A new project's Script tab with a two-scene script pasted into the box.](/docs/img/script-import.webp "Headings start scenes, NAME: lines are dialogue, and AMBIENCE: and [SFX: ...] lines are sound.")

### Choose Break into scenes

Choose **Break into scenes**, or press {kbd:Mod+Enter}. With a model connected, the model reads the script, keeps your words, and plans the shots. Without one, Noor reads the script's own layout.

### Check the scenes

The script appears as scenes and lines, ready to edit. Each time you break a script down, it becomes the next version.
:::

### How Noor reads a script

| Write | Noor makes |
| --- | --- |
| A heading such as `## Morning rush` or `Scene 2: Night`, or a place line such as `INT. CORNER CAFÉ - MORNING` | A new scene. |
| Plain text. A blank line starts a new line. | Narration. |
| `MAYA: One flat white, please.` or `MAYA (quietly): …` | Dialogue, spoken by that character. Names can be in any language, such as `ÉLISE:`. In a script without capital letters, such as one in Arabic, a `name:` line is dialogue when the name is one of the workspace's characters or already speaks in the script. |
| `AMBIENCE: busy café chatter, espresso machine` | The scene's ambience bed. |
| `[SFX: a cup set on a saucer]`, or any line in square brackets | A spot effect at that moment. |
| `RECITATION (18:25): The words` | A recitation line. Leave the words out if you'll add a recording. Without a reference it shows **Reference needed**. |
| `[MUSIC: …]` and `[ON SCREEN: …]` | A music cue and on-screen text, following the project's rules. |

With a model connected, looser scripts work too.

### Edit the script by hand

- **Edit as text** in the bar opens the whole script in the same layout. Your edit becomes the next version.
- Hover a line and choose **Edit line** to change its kind, speaker, recitation reference, text or direction, or to **Delete line**. A recitation line that has a recording can't be deleted. Changing its reference sets the recording or AI voice aside, because it was for the old verse.
- Choose **Add a line after** on a line, or **Add a line** at the end of a scene.
- The **Ambience** row under each scene heading describes the scene's sound bed. Choose **Edit** or **Add** to change it. You can change it even after the script is locked.
- **Play** next to a scene's title plays the scene with its pictures and sound. See [Play a scene and set its sound](/docs/sound/ambience-and-effects/#play-a-scene-and-set-its-sound).

If the script is locked, breaking down a new one asks once before it makes the next version. The locked version stays in the history.

You can also ask the coordinator for a script, or start a **Script** thread and paste your draft into its brief.
