---
title: Ambience and sound effects
description: Scene sound makes a still picture feel alive. Each scene gets a background bed and spot effects placed on the moments that need them.
---

## Layers of a scene

Think of a coffee shop scene. Under the narrator's voice you hear:

- **An ambience bed:** murmured conversation, the espresso machine, the hum of the room. It runs for the whole scene.
- **Spot effects:** a cup set on a saucer, footsteps across tiles, the bell over the door. Each one lands on a particular moment.
- **Music,** if the project allows it. See [Music](/docs/sound/music/).

The **Sound designer** builds the first two from the script.

## Where sound comes from in the script

Two parts of the script tell the Sound designer what to make:

- **The scene's setting.** The heading and summary of each scene, like `INT. LIGHTHOUSE STAIRS — NIGHT`, set the ambience.
- **Sound cue lines.** Lines marked {icon:audio-lines} in the Script tab, like "The lamp sputters. Wind through the stairwell", become spot effects at that point in the scene.

To ask for a particular sound, say where it goes when you brief the Sound designer:

> In scene 2, right after the first line, the door bell rings as someone leaves.

## Ask for the soundscape

Ask the coordinator, for example:

> Design the ambience for every scene, then the spot effects. Keep it quiet under the narration.

The coordinator starts a **Sound design** thread. Listen to the results in the thread or in **Audio** in the sidebar, then approve or ask for changes.

The Sound designer follows two rules on its own: it places no effects on a recitation line, and it follows the project's music setting.

## How the mix is built

Noor builds each scene's sound from the script like this:

- **The narration sets the clock.** Each line is placed at its voiced length, with 0.4 seconds of air after it. A line that isn't voiced yet is timed from its word count.
- **The place comes first.** About 0.6 seconds of ambience plays before the first line, and about a second of quiet follows the last one. If a sound cue comes after the last line, the scene stays open until its sound ends, for up to 10 seconds.
- **One looping bed per scene.** The ambience bed loops under the whole scene and crossfades into the next scene's bed over one second.
- **Effects land on their lines.** A sound cue's effect plays when the next spoken line starts. You can move it earlier or later. An effect stops when its scene ends.
- **Recitation plays alone.** Ambience, effects and music go silent from 0.4 seconds before each recitation line until 0.4 seconds after it. Narration and dialogue only lower them.
- **Shots follow the lines.** Each shot starts with its first line and stays on screen for at least 3 seconds.

### Starting levels

| Layer | Starting level |
| --- | --- |
| Narration and dialogue | 0 dB, the reference. |
| Recitation | 0 dB, the same as narration. Nothing else plays under it. |
| Ambience | −10 dB, dipping 8 dB further under narration and dialogue. |
| Effects | −8 dB, adjustable for each effect. |
| Music | −12 dB, dipping under narration and dialogue like the ambience. Only when the project allows music. |

## Play a scene and set its sound

You can hear a scene with all its layers before you render.

:::steps
### Open the scene

Choose **Play scene** on a scene's header in the **Storyboard** tab, or **Play** next to a scene's title in the **Script** tab. A window named after the scene opens.

![The scene window, paused on the first shot with its narration as a subtitle, and the project's levels below.](/docs/img/scene-player.webp)

### Play it

Choose **Play**, then **Pause** or **Resume**. Drag the position slider to jump. Narration shows as subtitles over the pictures. A note lists anything still missing, such as lines not voiced yet, recitation lines without a recording, a scene with no ambience bed, or shots with no picture. A recitation line without a recording holds 8 seconds of quiet in its place.

### Set the levels

Under **Levels for the whole project**, move the sliders for **Narration and dialogue**, **Recitation**, **Ambience**, **Effects**, **Music** and **Dip under speech** while it plays. Choose **Save levels** to keep them, or **Reset** to go back. The render uses the same levels.

### Adjust this scene's sounds

Under **Sounds in this scene** you'll find the **Ambience bed** and each sound cue:

- **This scene's ambience** sets the bed's level for this scene only.
- Each cue has its own **Level**, and **Start … s from its line** moves it from 5 seconds earlier to 10 seconds later.
- **Make** or **Make again** asks for a new sound, and the new one plays. **Version** switches between the sounds you've made or imported.
- Each sound is labelled **Placeholder**, **Generated**, **Imported** or **Your recording**.
:::

You can work on a scene's sound even after the script is locked.

### Import your own sounds

Choose **Import** on the ambience bed or a cue to use a sound of your own, such as a field recording of a real café:

1. Pick a WAV, MP3, M4A, OGG or FLAC file, up to 50 MB.
2. Choose **I recorded it** or **From a sound library**. A library sound needs a **Credit**.
3. Tick **I have the right to use this sound in this project.**, then choose **Import sound**.

> [!RULE] Recitation has its own recordings
> Recitation is never imported here. Recitation lines keep their own **Record** and **Upload** buttons in the Script tab. See [Recitation recordings](/docs/sound/recitation/).

## Sound providers

Ambience and effects come from **ElevenLabs** sound effects, with your own key: a looping 30-second bed for each scene and a short effect for each sound cue. See [Image and voice providers](/docs/accounts/media-providers/).

Until a key is added, ambience and effects are **placeholders**: a short noise bed per scene, so the rest of the work still runs.
