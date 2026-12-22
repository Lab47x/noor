---
title: Troubleshooting
description: Fixes for the most common problems, from installing Noor to threads that won't run and renders that are blocked.
---

## Installing and opening

### macOS says it can't check Noor for malicious software

Noor isn't from the Mac App Store, so macOS asks you to confirm the first time. Open **System Settings › Privacy & Security**, scroll to **Security**, choose **Open Anyway** next to the message about Noor, and confirm. You only do this once. See [Install Noor](/docs/get-started/install/).

### macOS says Noor "is damaged and can't be opened"

The copy you have was changed or only partly downloaded. Move Noor to the Trash, empty the Trash, download the installer again and install the new copy.

### Windows says "Windows protected your PC"

Choose **More info**, then **Run anyway**. Windows shows this for new apps it doesn't recognise yet.

## The coordinator and threads

### The coordinator gives short, keyword-like answers

Noor is in **offline mode** because no model is connected. The coordinator matches words in your message to kinds of work, and writing threads make placeholders. Connect a model in **Settings › Accounts**. See [Connect a model](/docs/accounts/overview/).

### A thread was created but nothing happens

Threads only run when a person runs them. Open the thread and choose {icon:play} **Run**. If **Run** isn't there, check the thread's status:

- {state:input|Waiting on you}: answer its decision card first.
- {state:blocked|Blocked}: it depends on threads that aren't resolved yet. Its page lists them.
- {state:waiting|Idle}: someone paused it. Choose **Resume**, then **Run**.

### Approve is greyed out

The thread has a question you haven't answered. Scroll the feed to the decision card, pick an option, then approve.

### A thread stopped at a budget

Noor stopped before the job reached the provider, so nothing was charged. The flag in the thread says how much was spent and the most the job would cost. Choose **Change the budget**, then **Save and go on**: the thread keeps what it made and carries on. See [Budgets](/docs/accounts/budgets/).

### Writing is paused although a model is connected

Your Claude or ChatGPT plan is used up or signed out, and Noor won't spend money on your API key without asking. Wait until the plan is back, sign in again in **Settings › Accounts**, or choose **Go on and pay** in **Settings › Budget**. See [When your plan runs out](/docs/accounts/budgets/#when-your-plan-runs-out).

### A thread failed

Open it and read the reason at the top of the feed. You can answer the agent's question, send a follow-up with new directions, or choose **Run** to try again. See [When a thread fails](/docs/projects/threads/#when-a-thread-fails).

### The coordinator won't make music

The project's music rule is **None** or **Imported tracks only**. Change it on the project's **Rules** tab if you want generated music, or import a track. See [Music](/docs/sound/music/).

### The coordinator won't make recitation

That's by design and can't be changed. AI never generates recitation. Record the line in the **Script** tab or upload a recording. See [Recitation recordings](/docs/sound/recitation/).

## Accounts and keys

### Claude Code was not found

Install Claude Code, then choose **Check again** on its card. If it's installed somewhere unusual, choose **Set where it is** and enter the full path to the `claude` program. See [Claude Code on this computer](/docs/accounts/claude-code/).

### Signing in with ChatGPT doesn't work

Signing in with ChatGPT needs a **ChatGPT Plus or Pro** plan. On other plans, use an [OpenAI API key](/docs/accounts/openai-key/) instead. If a sign-in seems stuck, choose **Cancel sign-in** and start again. Sign-in links expire after 10 minutes.

### A key is rejected when I save it

Noor checks every key with its company before saving it. Check that you copied the whole key with no spaces, that it hasn't been revoked, and that billing is set up on that account. Then paste it again.

### A connection that worked now says it needs you

The key may have been revoked or run out of credit, or the sign-in may have expired. Choose **Check again**. If it still fails, replace the key or sign in again.

### My connections show "not connected" on a new computer

Keys are sealed to the computer that saved them, so they don't come across when you copy your Noor folders. Add your keys and sign in again. See [Your data and keys](/docs/accounts/privacy/).

## Pictures and sound

### Pictures are landscapes and voices are tones

These are **placeholders**, used when there's no key for that kind of media or when the workspace is set to **Placeholders (free)**. Add your keys in **Settings › Media providers**. See [Image and voice providers](/docs/accounts/media-providers/).

### Recording doesn't pick up my voice

Noor needs permission to use the microphone. {os:Open **System Settings › Privacy & Security › Microphone** and turn on **Noor**. Then quit and reopen Noor.|Open **Settings › Privacy & security › Microphone** and make sure microphone access, and access for desktop apps, are on. Then close and reopen Noor.} Also check that the right microphone is chosen as your computer's input.

## Rendering

### The render button says "Render blocked"

At least one recitation line has no recording. Click the button to go to the **Script** tab, then record or upload the missing lines. The project's **Rules** tab also shows how many lines still need one. See [Render](/docs/projects/render/).

### A render says a recitation recording "is missing or cannot be read"

The file for that verse's recording was moved, deleted or damaged. Find the verse in the **Script** tab, record or upload it again, then choose **Render**. See [If a render fails](/docs/projects/render/#if-a-render-fails).

### A render stopped with "Noor was closed during this render"

Noor was quit while the render was running. Choose **Render** to start it again. See [If a render fails](/docs/projects/render/#if-a-render-fails).

### Where is my video file?

Choose **Save MP4** on the finished render, under **Renders** on the project's Overview. The save window starts in `Documents/Noor/Renders`. See [Watch and save the files](/docs/projects/render/#watch-and-save-the-files).

## Still stuck?

Check [Coming soon](/docs/help/coming-soon/) to see whether what you need isn't built yet.
