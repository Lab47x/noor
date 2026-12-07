---
title: Recitation recordings
description: Recitation lines, such as verses of the Quran, take only a recording a person makes in Noor or imports. AI never generates recitation, and this is not a setting.
---

> [!RULE] AI never generates recitation
> This is the one rule in Noor that no preset or project can change. Recitation lines take only a recording a person makes in Noor or imports with a credit. Agents may notice a missing recording and ask you for it, but they can never make one. Noor refuses any request to generate recitation audio, and a missing recording stops the render.

## What a recitation line is

In a script, a **recitation line** marks a place where a verse is recited, for example from the Quran. It holds the verse reference, such as `18:25`, and no text for an AI to read. The recitation itself always comes from a person.

Recitation lines appear in the Script tab as boxes with {icon:book-open} and the reference.

## Record a recitation in Noor

:::steps
### Find the line

Open the project's **Script** tab. Lines without a recording say **Recording needed**. You'll find the same list on the project's Overview under **Before the render**, and in voice threads that are waiting on you.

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

- **Voices are timed around them.** The Voice director leaves room for each recitation and checks that every one has a recording before it times a scene.
- **Nothing plays under them.** Ambience, effects and music go silent from 0.4 seconds before a recitation until 0.4 seconds after it, and no sound effects are placed on it. {soon}
- **The render waits for them.** The project can't render while any recitation line in the working script has no recording. If a recording's file goes missing or can't be read, the render stops and names the verse. {soon}
- **They belong to their verse.** If you change a line's reference, for example from 18:25 to 18:26, its recording is set aside, because it was for the old verse. A message titled **Reference changed** says so. Record or import the new verse. {soon}
- **They're kept with their credit** in **Audio** in the sidebar, marked as recorded or imported.

## What happens if you ask for recitation

If you ask the coordinator or an agent to make recitation in any way, for example "add a recited verse here", it explains that AI never generates recitation and lists the lines still waiting for a recording. Speech, music and sound jobs on a recitation line are refused before they reach any AI provider.

## Projects without recitation

Most projects never use recitation lines, and this page doesn't apply to them. The rule only matters when a script includes them.
