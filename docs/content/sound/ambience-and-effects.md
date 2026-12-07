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

## How the mix is built {soon}

In the first release, scene sound is built and mixed like this:

:::steps
### The narration sets the clock

Every narration line is voiced first, and its real length times the scene.

### One looping bed per scene

The ambience bed is 20 to 30 seconds long and loops seamlessly for the length of the scene, with a one-second crossfade into the next scene.

### Effects land on their lines

Each spot effect starts with the line it belongs to. You can nudge it earlier or later.

### Levels keep speech clear

| Layer | Level |
| --- | --- |
| Narration | The reference level. |
| Recitation | The same as narration. Ambience and music dip further underneath, and no effects are placed on it. |
| Ambience bed | Low between lines, lower again under speech. |
| Spot effects | A little louder than the bed, adjustable per effect. |
| Music | Well under speech. |
:::

You'll also be able to **import your own sounds**, such as a field recording of a real café, and use them as a bed or an effect, and to **preview a scene** with every layer playing before you render.

## Sound providers {soon}

In the first release, ambience and effects come from **ElevenLabs** sound effects, with your own key: a looping 30-second bed for each scene and a short effect for each sound cue. See [Image and voice providers](/docs/accounts/media-providers/).

Until a key is added, ambience and effects are **placeholders**: a short noise bed per scene, so the rest of the work still runs.
