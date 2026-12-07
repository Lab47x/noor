---
title: Image and voice providers
description: Pictures, narration and scene sound come from your own accounts at Google, OpenAI and ElevenLabs. Add a key once, then choose a model for each kind of media in every workspace.
badge: Coming soon
---

> [!SOON] Arriving with the first release
> This page describes the **Media providers** tab in Settings, which arrives with the first release. Until then, every picture and sound in Noor is a free placeholder.

## How media is made

The model you connect in [Accounts](/docs/accounts/overview/) writes: scripts, research and replies. Pictures and sound come from **media providers**, companies that make images and audio:

| Kind of media | Providers | What it makes |
| --- | --- | --- |
| **Images** | Google Gemini or OpenAI | Keyframe candidates for each shot, character sheets and location references. |
| **Narration** | ElevenLabs | The narrator's voice for every narration line, and dialogue when characters speak. |
| **Ambience and effects** | ElevenLabs | A looping background bed for each scene and a short effect for each sound cue. |

You use your own account at each company and pay it directly. Noor never charges you for media.

> [!RULE] Recitation is never generated
> No provider is ever asked to make recitation. Noor refuses speech jobs for recitation lines before any provider is called. See [Recitation recordings](/docs/sound/recitation/).

## Add your keys

:::steps

### Open Media providers

Press {kbd:Mod+,} to open **Settings**, then choose the **Media providers** tab.

### Add a Google Gemini key

Create a key in [Google AI Studio](https://aistudio.google.com/apikey). Image generation needs billing turned on for the key's Google Cloud project. Paste the key into **Google Gemini API key** and save it.

### Add an ElevenLabs key

Create a key in [ElevenLabs, API keys](https://elevenlabs.io/app/settings/api-keys). Give it access to **Text to Speech**, **Sound Effects** and **Voices** (read). Paste it into **ElevenLabs API key** and save it.

### Use OpenAI for images (optional)

OpenAI images use the same **OpenAI API key** as writing. If you've already added one in [Accounts](/docs/accounts/openai-key/), it shows here as connected. To add, change or remove it, follow the link on its card to Settings, Accounts.

:::

Noor checks each key with its company before saving it, then seals it on your computer. Each card offers **Check again** and **Remove**, just like the cards in Accounts.

You don't need every key. With only a Gemini key, for example, you get real pictures and placeholder sound.

## Choose models for a workspace

Under the keys, a section named after your workspace sets what each kind of media uses there. Each workspace keeps its own choices, so a documentary workspace and a fiction workspace can use different models.

| Setting | Choices |
| --- | --- |
| **Images** | **Automatic** uses Gemini if you've added its key, otherwise OpenAI. Or pick a named Gemini or OpenAI model. |
| **Narration** | **Automatic** uses ElevenLabs' recommended narration model. Or pick another ElevenLabs model, such as a cheaper one for drafts. |
| **Ambience and effects** | **Automatic** uses ElevenLabs Sound Effects. |
| **Narrator voice** | Any voice in your ElevenLabs account, including voices you designed there, or cloned with the speaker's consent. Choose the play button to hear a sample. Left empty, Noor uses the first voice in the account. |
| **Images per shot** | One image, or 2 to 4 candidates to pick from. The default is 2. |

Every model in a menu shows the company's list price next to its name, so you can see what a choice costs before you make it. Under each menu, a line says what the workspace uses right now.

> [!TIP] Try a whole story for free
> Pick **Placeholders (free)** in any menu to keep that kind of media free while you work on the script and the storyboard. Switch to a real model when you're ready.

## Placeholders

When a kind of media has no key, or you chose **Placeholders (free)**, agents still run from start to finish:

- **Pictures** are simple placeholder landscapes, marked **stub** in [Media](/docs/workspace/media/).
- **Narration** is a tone pattern the length of the line, so timing still works.
- **Ambience and effects** are a short noise bed.

The thread that made them says which key to add, and the settings line reads "Placeholders for now". After you add the key, new work uses the real model. To redo placeholder work, send the thread a follow-up such as "Make these again with the real model", then choose **Run**.

## What it costs

Media is billed per use by each company:

- **Images** are billed per picture. More candidates per shot cost more, and you only keep one.
- **Narration** is billed by the number of characters voiced.
- **Ambience and effects** are billed by the length of the sound.

Noor records the cost of every job with the file it made, and counts it toward the thread and project [budgets](/docs/get-started/concepts/#budgets). A job that would go over a budget is refused and flagged in its thread, so nothing runs up a bill without you knowing.

## Video

Video generation isn't part of the first release. See [Coming soon](/docs/help/coming-soon/).
