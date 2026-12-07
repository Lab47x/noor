---
title: Anthropic API key
description: Use an Anthropic API key so Noor writes with Claude, billed per request to your Anthropic account.
---

## Get a key

:::steps
### Open the Claude Console

Sign in to the [Claude Console](https://platform.claude.com/settings/keys) and open **API keys**. Set up billing if you haven't already.

### Create a key

Create a new key and give it a name you'll recognise, like "Noor on my laptop". Copy it. Keys start with `sk-ant-`.
:::

## Add it to Noor

:::steps
### Open Settings, Accounts

Press {kbd:Mod+,}. Find **Anthropic API key** under **Anthropic**.

### Paste the key

Paste it into **API key** and choose **Save key**. Noor checks the key with Anthropic before saving it.

### Done

The card shows {state:done|Connected} and the last characters of the key. Requests are billed to your Anthropic account.
:::

Pick a **Model** on the card to choose which Claude model Noor uses.

## Manage the key

- **Check again** tests the key with Anthropic.
- **Replace key** swaps in a new key, for example after you rotate keys.
- **Remove** deletes the key from Noor.

> [!TIP] Keep an eye on cost
> Every request Noor makes is billed to your Anthropic account. Set spending limits in the Claude Console, and use project and thread budgets in Noor. See [Budgets](/docs/get-started/concepts/#budgets).
