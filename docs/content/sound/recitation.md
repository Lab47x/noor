---
title: Recitation
description: Recitation lines, such as verses of the Quran, can be recorded, imported or voiced by AI. Your project's rules decide which.
---

In a script, a **recitation line** marks a place where a verse is recited, for example from the Quran. It holds the verse reference, such as `18:25`, and can hold the words as well.

Recitation lines appear in the Script tab as boxes with {icon:book-open} and the reference.

## Decide where recitation comes from

Your project's **Recitation** rule has two choices. Change it on the project's **Rules** tab, or in the preset for every project that follows it.

| Choice | What happens |
| --- | --- |
| **AI voice or recordings** | A voice thread can voice the line, and you can record or upload it. This is how a new workspace starts. |
| **Recordings only** | Only a recording a person makes or imports. AI never voices the line, and the render waits until every one has a recording. |

A second rule, **Silence around recitation**, stops ambience, effects and music while a recitation plays. See [Rule settings](/docs/reference/rule-settings/#recitation).

If you made a project before this was a setting, it stays on **Recordings only** with the silence on until you change it.

## Record a recitation in Noor

:::steps
### Find the line

Open the project's **Script** tab. A line without sound says **No voice yet**, or **Recording needed** where the project takes recordings only. Those projects also list the lines on the Overview under **Before the render**, and in voice threads that are waiting on you.

### Choose Record

The recording window opens on the **Record** tab.

![The recording window for a recitation line.](/docs/img/record-recitation.webp)

### Record

Choose the {icon:mic} button and recite the verse. Choose it again to stop. The timer shows how long you've recorded.

The first time, your computer asks whether Noor may use the microphone. Choose **Allow** or **OK**.

### Listen, then save

Play your recording back. If you're happy, choose **Save recording**. To try again, choose the record button and record a new take.
:::

The line now shows **Recorded in Noor** and a player. Choose **Replace** to record it again later.

## Import a recording

If you have a recording already, from a reciter you work with or a licensed collection, import it:

1. Choose **Upload** on the line, or switch to the **Upload** tab in the recording window.
2. Pick the audio file. Noor takes MP3, WAV, M4A, OGG or WebM files up to 50 MB.
3. Enter a **Credit**: the reciter's name, the source and the licence.
4. Tick **I have the right to use this recording in this project**.
5. Choose **Save recording**.

The line shows **Licensed recording** with the credit.

## What Noor does with recordings

- **A recording comes first.** Once you add one, it plays instead of any AI voice on that line.
- **They can hold the render.** With **Recordings only**, the project can't render while any recitation line in the working script has no recording. In every project, if a recording's file goes missing or can't be read, the render stops and names the verse.
- **They belong to their verse.** If you change a line's reference, for example from 18:25 to 18:26, its recording is set aside, because it was for the old verse. A message titled **Reference changed** says so. Record or import the new verse.
- **They're kept with their credit** in **Audio** in the sidebar, marked as recorded or imported.

## Have AI voice a line

This needs the **AI voice or recordings** choice.

1. On the Script tab, choose **Edit line** and add the words to read. The voice reads exactly those words, so a line with only a reference is skipped.
2. Ask the coordinator, for example "Voice the recitation in scene 6", or start a **Voice** thread and choose **Run**.

The line then shows **AI voice** and a player. It uses the workspace's narrator voice. If you change the words, the old voice is set aside and the next voice thread reads the new ones. Choose **Record instead** to use your own recording.

> [!NOTE] It is a narrator reading, not a trained reciter
> An AI voice reads the words you typed. It doesn't know the rules of recitation, so listen closely before you use it.

## If your project takes recordings only

If you ask the coordinator for recitation, it says the project takes recordings only and lists the lines still waiting. Speech, music and sound jobs that ask for recitation are refused before they reach any AI provider.
