---
title: Storyboard
description: The storyboard breaks each scene into shots. Every shot gets a picture, a camera move and a length, and you pick the keyframe from the candidates.
---

## How shots work

Once the script is locked, the **Storyboard artist** breaks each scene into **shots**. A shot is one picture on screen. Each shot has:

- a **number**, like `3.2` for the second shot of scene 3,
- a short **description** of what we see,
- a **camera move**: Push in, Pull out, Pan left, Pan right, Tilt, or Hold,
- a **length** in seconds, taken from the narration it sits under,
- the **characters** in it, with how each may be shown,
- the **prompt** sent to the image model.

In an **Images + sound** project, each shot is a still picture that holds for its length with a slow camera move.

## Read the storyboard

Open a project and choose the **Storyboard** tab.

![The Storyboard tab, shots grouped by scene.](/docs/img/storyboard.webp)

The bar at the top shows the number of shots, the total length, and how many are approved, waiting for you to pick a picture, or still planned.

Each shot card shows its picture (or **No keyframe yet**), its number and length, the camera move, its state and its description. Underneath, small tags list the characters in the shot, how many candidates there are to pick from, and **Recording needed** if the project takes recordings only and a recitation line under the shot has none.

| State | Meaning |
| --- | --- |
| **Planned** | The shot is described but has no pictures yet. |
| **Pick a keyframe** | Candidates are ready. Choose one. |
| **Approved** | The shot has its keyframe. |

## Pick a keyframe

:::steps
### Open the shot

Click a shot marked **Pick a keyframe**.

### Compare the candidates

The shot opens with its description, the prompt the image model received, and every candidate picture.

![A shot with its prompt and four candidate pictures.](/docs/img/shot-candidates.webp)

Check each one against the shot's description. Does it follow the depiction rules for the characters in it? Does it match the project's style and the shots around it?

### Pick one

Click the picture you want. Noor marks it with a check and makes it the shot's keyframe. You can change your pick at any time by clicking another candidate.
:::

When every shot in the storyboard thread has a keyframe, open the thread and choose **Approve**. If your project uses the **Board approval** gate, approving the board lets motion and the edit start.

## Ask for new pictures

If none of the candidates work, tell the Storyboard artist what to change. Reply in the storyboard thread, or ask the coordinator:

> Redraw shot 3.2. The sun should be low on the right and the light should pass the entrance without going inside.

Be specific about what's wrong: framing, light, a character's look, or something the depiction rules don't allow.

> [!TIP] Keep characters consistent
> Agents draw characters from their **character sheets** and **reference tokens**, like `@dog_ref`. If a character keeps coming out wrong, fix the sheet once in [Characters](/docs/workspace/characters/) rather than correcting every shot.

## Make shots from your scenes

Noor plans the shots when you break the script into scenes. A scene gets about one shot for every 8 seconds of narration, and the first shot sets up the place. Until a script is broken down, the Storyboard tab says **No storyboard yet**.

Each shot's window shows its **Prompt**, the description the picture is drawn from. Change it, choose **Save**, then choose **Draw** (or **Draw again**) to draw new candidates. The number of candidates follows **Images per shot** in [Image and voice providers](/docs/accounts/media-providers/).

Choose **Play scene** on a scene's header to watch its shots with the narration and sound. See [Play a scene and set its sound](/docs/sound/ambience-and-effects/#play-a-scene-and-set-its-sound).
