---
title: Narration
description: The narrator's voice carries the story. The Voice director voices each narration and dialogue line, and the narration sets the timing for everything else.
---

## How narration is made

The **Voice director** voices the script one line at a time. Each narration line gets its own audio file, so you can redo a single line without touching the rest. When a line is voiced, the Script tab shows a {icon:volume-2} speaker and the line's length after it.

The narration is the project's clock. Each shot lasts as long as the lines under it, plus a short pause, so a retake or a new language re-times the scene by itself.

## Voice the narration

Ask the coordinator, for example:

> Voice the narration for scenes 1 to 3. Calm and warm, around 150 words a minute.

The coordinator starts a **Voice** thread. When it's done, play any line from the thread or the Script tab, then approve the thread or ask for changes.

Before it voices anything, the Voice director checks every **recitation** line for a recording. If one is missing, the thread asks you for it and waits. AI never voices recitation. See [Recitation recordings](/docs/sound/recitation/).

## Direct the delivery

Each line can carry a **direction**, such as "Slower" or "Close softly". Hover a line in the Script tab to see it. To change how something is read, reply in the voice thread:

> Line 4.2 is too fast. Read it as reported speech, a little lower.

## Narration only, or characters speak

The project's **Narration only** rule decides who speaks:

- **On:** a narrator tells everything. Nobody speaks on screen, and the Screenwriter writes no dialogue.
- **Off:** characters may speak their own lines, and the Voice director voices dialogue as well.

Change it on the project's **Rules** tab. See [Rule settings](/docs/reference/rule-settings/#narration-only).

## Other languages

The **Localizer** translates narration and on-screen text, and voices dubbed narration in each language the project lists. Subtitles come from the same translation. Ask the coordinator, for example "Translate the subtitles into Urdu".

## The narrator's voice {soon}

In the first release, narration is voiced by **ElevenLabs** with your own key. In **Settings › Media providers**, each workspace picks the narration model and the **narrator voice**: any voice in your ElevenLabs account, with a sample to listen to first. Each line is voiced with the lines around it, so the delivery flows from one line to the next. See [Image and voice providers](/docs/accounts/media-providers/).

Until a key is added, voiced lines are **placeholders**: a tone pattern the length of the line, so timing still works. Hover the {icon:volume-2} speaker on a line to see whether it's a placeholder.
