---
title: Render your story
description: Rendering turns the approved pictures, narration, scene sound and recordings into a finished video file on your computer.
---

## Before you render

The **Render** button sits at the top right of a project's Overview, Script and Storyboard tabs. Noor checks the project before it renders. Look at **Before the render** on the project's Overview to see what's left:

- **Blockers** stop the render. Today there's one kind: a recitation line with no recording, in a project whose rules take recordings only.
- **Warnings** don't stop it, but you'll usually want to fix them first, for example a script that isn't locked yet, or shots without an approved keyframe.

![The Before the render section, listing two recitation lines that need a recording.](/docs/img/project-overview.webp "This project takes recordings only, so the button reads Render blocked while any recitation line has none.")

> [!NOTE] When a missing recording blocks the render
> If the project's **Recitation** rule is **Recordings only**, the button reads **Render blocked** while any recitation line in the working script has no recording. Click it to go to the Script tab and record or upload the missing lines. In other projects a line without sound is only a warning, and plays as a pause. See [Recitation](/docs/sound/recitation/).

## Render

Choose **Render**. Noor renders the project's source language on your computer, in the background, so you can keep working while it runs.

## Follow a render

Noor shows **Rendering started** and adds a row under **Renders** on the project's **Overview**.

![A finished render under Renders, with Watch, Save MP4, Save WAV mix and Save subtitles.](/docs/img/renders.webp)

Each row shows the language and length, such as **English · 0:12**. While the render runs, a progress bar shows its stage:

1. **Waiting to start**: renders run one at a time.
2. **Laying out the timeline**
3. **Mixing the sound**
4. **Setting the loudness**
5. **Drawing the picture**
6. **Saving to the library**

When it's done, the row shows the loudness, the video encoder and the file size, for example **−14.0 LUFS · H.264 (VideoToolbox) · 312 MB**. It shows **Silent** if the story has no sound yet.

## Watch and save the files

On a finished render:

- **Watch** plays the video in Noor. **Close** hides it.
- **Save MP4**, **Save WAV mix** and **Save subtitles** each ask where to save the file. The save window starts in `Documents/Noor/Renders` and names the file after the project and language, such as `The Lantern Market (English).mp4`.

Noor also keeps every render in its library under `Documents/Noor/media`, so you can save it again later.

## What a render makes

| File | What it is |
| --- | --- |
| **MP4** | The finished video at 1080p and 30 frames a second, in the project's frame. Every shot's picture moves slowly with its camera move, with a short fade in and out. The full sound mix and a subtitle track are included. |
| **WAV mix** | The final sound mix on its own, at 48 kHz and 24-bit, for podcasts, music platforms or further editing. |
| **Subtitles (SRT)** | Narration and dialogue timed to the voice, at most two lines of 42 characters at a time. A long line is split between words over several subtitles, and no words are dropped. Recitation lines appear only where the line has text. Upload it alongside the video. |

| Frame | Video size |
| --- | --- |
| 16:9 | 1920 × 1080 |
| 9:16 | 1080 × 1920 |
| 1:1 | 1080 × 1080 |
| 4:5 | 1080 × 1350 |
| 21:9 | 2520 × 1080 |

The sound is mixed so speech always sits on top: ambience and music dip under every voice, or go silent during recitation if your rules say so, and the whole mix is levelled to −14 LUFS, a standard loudness for online video. The levels come from [Play a scene and set its sound](/docs/sound/ambience-and-effects/#play-a-scene-and-set-its-sound).

A few things to know:

- Each shot uses its picked keyframe. A shot with candidates but no pick uses its newest candidate, and a shot with no picture yet holds a dark frame.
- On-screen text appears in the subtitles. It isn't drawn onto the picture yet.
- Video is encoded by your computer's own encoder: VideoToolbox on a Mac, Media Foundation on Windows. Everything needed to render ships with Noor, so there's nothing else to install.

## If a render fails

The row says why. A render that was still running when Noor closed says **Noor was closed during this render. Render again.** Choose **Render** to start it again.

If a recitation recording's file was moved, deleted or damaged, the render stops with a message such as **The recitation recording for 18:25 is missing or cannot be read. Record or import it again, then render.** Record or upload that verse again in the **Script** tab, then choose **Render**. If Noor can't render on this computer at all, the Renders section says **Rendering is not available** and gives the reason.

## Preview a scene first

Before you render the whole story, choose **Play scene** on a scene in the **Storyboard** tab to watch its pictures with every sound layer playing. Levels you save there are used in the render. See [Play a scene and set its sound](/docs/sound/ambience-and-effects/#play-a-scene-and-set-its-sound).
