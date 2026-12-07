---
title: Media library
description: Every picture and sound made, recorded or imported in the workspace, newest first, with where it came from.
---

The sidebar has three media pages: **Image generation**, **Video generation** and **Audio**. They gather media from every project in the workspace.

## Image generation

Every picture agents have made, including candidates you didn't pick. Press {kbd:G} then {kbd:M} to open it.

![The Image generation page, a grid of pictures from every project.](/docs/img/media-images.webp)

Under each picture you'll see its project, its shot, and whether it's a candidate or the picked keyframe. Hover a picture to see the prompt and the model that made it. Placeholder pictures are marked **stub**.

## Audio

Voices, ambience, effects, music and recitation recordings.

![The Audio page, with recordings and generated sound.](/docs/img/media-audio.webp)

Each item has a player, its length and its project, and shows where it came from:

- **generated**, with the model name,
- **recorded** in Noor by a person,
- **imported** by a person, with the credit.

Recitation is only ever recorded or imported. It never appears as generated.

## Video generation {soon}

Video generation, and the Animation and Hybrid project modes that use it, are coming after the first release. See [Coming soon](/docs/help/coming-soon/).

## Where the files live

Every file is saved on your computer under `Documents/Noor/media`, in a folder for its workspace and project. Each one also keeps its **provenance**: the provider, model, prompt, cost and the thread that made it.
