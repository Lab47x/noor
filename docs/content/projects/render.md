---
title: Render your story
description: Rendering turns the approved pictures, narration, scene sound and recordings into a finished video file on your computer.
---

## Before you render

The **Render** button sits at the top right of a project's Overview, Script and Storyboard tabs. Noor checks the project before it renders. Look at **Before the render** on the project's Overview to see what's left:

- **Blockers** stop the render. Today there's one kind: a recitation line with no recording.
- **Warnings** don't stop it, but you'll usually want to fix them first, for example a script that isn't locked yet, or shots without an approved keyframe.

![The Before the render section, listing two recitation lines that need a recording.](/docs/img/project-overview.webp "While any recitation line has no recording, the button reads Render blocked.")

> [!RULE] A missing recitation recording blocks the render
> AI never generates recitation, so Noor can't fill a missing one in. While any recitation line in the working script has no recording, the button reads **Render blocked**. Click it to go to the Script tab and record or upload the missing lines. See [Recitation recordings](/docs/sound/recitation/).

## Render

Choose **Render**. Noor queues the render for the project's source language and the **Editor** assembles it from approved material only.

## What a render makes {soon}

In the first release, a render runs on your computer and makes three files in the project's render folder under `Documents/Noor/media`:

| File | What it is |
| --- | --- |
| **MP4** | The finished video: every shot's picture with its camera move, short crossfades between shots, and the full sound mix. 1920 × 1080 for 16:9 projects, 1080 × 1920 for 9:16. |
| **WAV** | The final sound mix on its own, for music platforms, podcasts or further editing. |
| **SRT** | Subtitles made from the narration timings, ready to upload alongside the video. |

The sound is mixed so speech always sits on top: ambience and music dip under narration and recitation, and the whole mix is levelled to a standard loudness for online video.

You'll see the render's progress in the project. You can keep working while it runs.

## Preview a scene first {soon}

Before you render the whole story, choose **Play scene** on a scene in the **Storyboard** tab to watch its pictures with every sound layer playing. Levels you save there are used in the render. See [Play a scene and set its sound](/docs/sound/ambience-and-effects/#play-a-scene-and-set-its-sound).
