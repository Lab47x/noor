---
title: Characters
description: Character sheets keep every picture of a character consistent, and decide how each character may be shown. Every project in the workspace shares them.
---

## The Characters page

Choose **Characters** in the sidebar, or press {kbd:G} then {kbd:C}.

![The Characters page with a card for each character.](/docs/img/characters.webp)

Each card shows the character's colours, name (and name in the source language), role, reference token, how they may be shown, a short description of their look, the projects they appear in, and how many shots they're in.

## Add or edit a character

Choose **New character** at the top right, or click a character's card to edit it.

![A character sheet with name, role, reference token, depiction, look, depiction rules and things never to change.](/docs/img/character-sheet.webp)

| Field | What it's for |
| --- | --- |
| **Name** | The name agents and you use. |
| **Name in the source language** | The name as written in the script's language, if it differs. |
| **Role** | Lead, narrator, companion, and so on. |
| **Reference token** | A short handle like `@maren` that ties every picture of this character to the same reference images. Agents put it in image prompts. |
| **Depiction** | How this character may be shown. See below. |
| **Look** | A plain description: build, age, clothing, colours. |
| **Depiction rules** | Extra rules about showing this character, one per line, such as "Always seen from behind". |
| **Never change** | Traits that must stay the same in every shot, one per line, such as "Red scarf" or "Scar over the left eye". |

Choose **Save**. Threads read the new sheet from their next step.

## Depiction: how a character may be shown

Every image and video job for a character follows its depiction setting:

| Setting | What agents may show |
| --- | --- |
| **Shown in full** | The character in full, face included. |
| **No face** | The character, but never the face: from behind, hooded, at a distance or out of focus. |
| **Light only** | No figure at all. The character's presence is shown only as light. |
| **Silhouette** | Only a dark outline against light. |
| **Never shown** | The character never appears in a picture. They may be heard or mentioned. |

A new character starts with the depiction set in the workspace's default preset, on the **Rules** page. Check the setting on every new sheet before you save it.

> [!TIP] Depiction is set per character, not per project
> A single story can mix depictions: a lead shown in full and another figure never shown. The **Continuity reviewer** checks keyframes against each character's setting, and the storyboard tags every shot with the characters in it and how they may be shown.

## Characters in a project

A project's Overview lists its **Cast**: the characters that appear in it, with their depiction and reference token. Storyboard shots tag the characters in them.
