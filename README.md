# Noor

A desktop app for making stories, for macOS and Windows. A workspace holds shared characters, styles, voices, agents and rule presets. Each project (one film or episode) has its own coordinator, memory and threads, where agents write scripts, draw keyframes, voice narration, design sound and assemble the edit. Output is images with sound, or animation.

Everything a creator makes stays on their computer: the database lives in the app's data folder and media files live in a library folder. Only calls to the model and media providers the creator connects leave the computer.

## What works now

### Directing a film in one conversation

Open **Noor** in the project header. The same conversation follows you through Script, Storyboard and Play film. Expand a work item to reply, start one pass, inspect results or answer a decision. **Run to review** shows a confirmation before invoking configured providers. Connected models can charge for project chat or a run. Pin directions to keep them in future writing and image prompts. Pinning, replying to an existing assignment and leaving a frame note are local operations.

In **Storyboard → Play film**, pause on a shot with another shot after it in the same scene. Type “Hold this shot half a second longer. Keep the music and the full duration.” Compare **Original** and **Preview**. **Accept timing** saves a new picture version without changing audio or the duration. You can also specify frames, for example “Trim this shot by 6 frames”. Other frame notes create a scoped brief for a writer or continuity reviewer. Choose **Project** to return to general conversation.

Editors can open **Inspect work** from the conversation or thread. It shows the current brief, previous runs, available prompts, ordered references, takes, camera guides, render plans, decisions and charges or estimates. Older jobs may lack recorded input details. A pass approval applies to that run. Script locking and provider spending have separate controls.

### Reviewing the whole film

Choose **Stage reviews** in the project conversation or type “Review the storyboard”. This opens the review locally. Typing “Approve the prototype” also opens the review and leaves the final decision to you.

1. **Lock the script.** Even a pasted script can be read and signed here. Noor reuses an existing review of the same words. Revisions to a locked script start a new version.
2. **Review the storyboard.** Pick a keyframe for each shot, then request a review. Inspect the saved shot order, prompts, references, camera directions and project rules. If the board includes temporary art, acknowledge that before approving it.
3. **Review the prototype.** Play the captured cut with its own picture timing and sound. Check silent sections, placeholder audio and applicable camera guides. Approving this cut hands it to production planning. No generation starts and no credits are spent. Source review, spending and final delivery remain separate decisions.

Editors can request changes or reopen an approval with a reason. A timing or audio edit leaves the storyboard approval intact. Reopening the board requires a fresh prototype decision. Open an earlier receipt in the conversation to see what changed or play the saved cut read-only. Reviews keep the exact choices and reference existing files in the library, so keep those files available. These decisions cover the whole film. The Render button still exports the working edit.

### Studio capabilities

- **First run.** A new install starts empty. The welcome screen asks for your name and your first workspace, and can add the sample projects to look around in. There is no account: the person at this computer owns everything. More workspaces come from the workspace menu, each with one empty rule preset.
- **Video generation: coming soon.** The offline launch makes still images with narration and sound. Everything built for video stays in the code and shows as Coming soon: the Video generation page, the Animation and Hybrid project modes, motion and animation threads, the Animator agent. The API refuses to start any of it, and `VIDEO_ENABLED` in `src/shared/domain.ts` turns it all back on.
- **Workspaces and projects.** Projects pick a rule preset and can override it. Each project has a coordinator chat, threads, a script, a storyboard, memory files and rules.
- **Threads.** Status, checklist, event feed, outputs, decision cards, dependencies, review (approve or ask for changes), pause and resume. Follow-ups in the project chat go to the open thread already on that work.
- **Decisions** are recorded against the signed-in reviewer. Request a script review from a script thread that is ready for review. A lock applies only to the reviewed version and words. If the script changed, request a fresh card. Noor mirrors decisions to `decisions.md` while space remains.
- **Cut timing** on Storyboard lets editors fix picture cuts at 24, 25, 30 or 60 fps. Select an earlier version to load its frame counts and save it as a new revision, or restore automatic timing to follow narration. An unboarded scene appears as a gap. Speech can cross a shot cut. Sound or text that exceeds the scene blocks export until resolved. Timing history belongs to one script version.
- **Script continuity** carries forward unchanged takes and keyframe picks when an import matches a scene, line or shot uniquely. Ambiguous material stays unlinked. **Cut timing** can load matched shot lengths from the preceding draft for review. Save to apply them.
- **Play film** on Storyboard plays all scenes on the same clock as export. Step through frames or loop a join. Frame notes belong to the cut you watched. Assign one to a screenwriter or continuity reviewer to create a thread. You decide when to run it. Saving and assigning notes use no credits.
- **Rehearse shot** in a shot's detail opens a camera rehearsal using a studio stand-in. Match the cut, adjust the lens and timing, compare with a picked frame and save versions locally. Approval applies to that camera guide only. **Motion guide** on Storyboard opens a separate staircase study. Both run without generation credits. See the [native build and scene format](native/motion-guide/README.md).
- **Settings → Connectors** offers optional, read-only Higgsfield MCP discovery. An owner or admin must enable it and press **Test server**. Opening Settings makes no external request. Sign-in, file transfer and generation are disabled.
- **Connector spending** on Overview shows local balances and attempts separate from existing media jobs. Simulated and provider balances stay separate. Tests exercise quotes, human approval, reservations, uncertain outcomes, charges and refunds. Live connector dispatch is disabled.
- **Rules people set themselves.** Noor ships no content rules. On the Rules page people write their own in plain words, which go to the coordinator, the text threads and every image prompt, and choose settings: depiction of new characters, music (none, imported only, generated), recitation (AI voice or recordings, or recordings only), silence around recitation, source review with named approvers, approval gates, narration only and lip sync. Presets live in the workspace (admins add, copy, rename and delete them) and projects override single rules.
- **Settings are held, not suggested.** The job layer refuses a job the project's settings rule out, and the database repeats the check for music and recitation. Where a project takes recordings only for recitation, the coordinator says so, generated recitation is refused and never plays, and a render is blocked while any recitation line has no recording. Migration `0006_your_rules.sql` moved existing workspaces to this model: presets made before it keep recordings only and silence around recitation, now as settings.
- **Job layer.** Every provider call goes through a policy check, then budget checks for the thread and the project, then the provider. Outputs are stored as files in the library folder and as assets with provenance (provider, model, prompt, cost, thread).
- **Accounts (Settings, Accounts).** Connect the model the coordinator and agents write with: Claude Code on this computer, an Anthropic API key, Continue with ChatGPT, or an OpenAI API key. With one connected, the coordinator answers in the project chat and starts the threads it picks (the project rules still decide what may start), and text threads (script, research, revisions) produce a real draft. Without one it runs offline, routing by keyword.
- **Media providers (Settings, Media providers).** The creator's own keys make the media: Google Gemini or OpenAI for images, ElevenLabs for narration, scene ambience and spot effects. Each workspace picks a model per kind of media (or Automatic, or free placeholders), the narrator voice from the creator's ElevenLabs account, and how many image candidates to draw per shot (two by default). Storyboard threads send each shot's cast reference images and depiction rules with the prompt, at the project's frame. Voice threads narrate with the lines before and after for continuous delivery and keep word timings. Sound threads make a looping 30-second ambience bed per scene plus a spot effect for each sound cue (a cup set down, footsteps, a door).
- **Script to scenes.** On a project's Script tab, write or paste a script and press **Break into scenes**. With a model connected, the model breaks it down, keeping the creator's words, and plans the shots; without one, Noor reads the script's layout (`## Scene` or `INT. PLACE - TIME` headings, `NAME: line` dialogue, `AMBIENCE:` for the scene's sound bed, `[SFX: ...]` for spot effects, `RECITATION (18:25): ...` for recitation, `[MUSIC: ...]`, `[ON SCREEN: ...]`) and plans about one shot per 8 seconds of narration. Each import is a new script version; earlier versions and their shots stay in the history. Lines can be edited, added and deleted by hand (changing a voiced line sets its old voice aside), **Edit as text** imports an edited copy as the next version, a scene's ambience can be edited even after the script is locked, and a shot's prompt can be edited and drawn again from the Storyboard.
- **Sound design and Play scene.** Each scene has an ambience bed that loops under it (made from the scene's ambience, or imported), and each sound cue line has its spot effect, placed where the next line starts and moved earlier or later by its offset. **Play scene** on the Storyboard (or **Play** next to a scene on the Script tab) plays the scene the way the render will: the narration sets the clock (voiced lengths, or an estimate from the word count until a line is voiced, with 0.4 s of air between lines), each shot holds at least 3 s with a slow camera move, subtitles show the line being spoken, and ambience and music dip under speech. Levels per layer (narration, recitation, ambience, effects, music, and the dip) change live and **Save levels** keeps them on the project's timeline; each scene's ambience and each cue have their own level too. Every sound can be made again, imported (your own recording, or a library sound with its credit), or switched back to an earlier version. The timeline is built in `src/api/timeline.ts` and the rules are in `src/shared/timeline.ts`.
- **Render** in the project header queues a local FFmpeg export with the current cut, selected assets, subtitle cues and mix settings. Automatic timing exports at 30 fps. Authored cuts use their saved rate. Overview offers playback and downloads for the 1080p MP4, WAV mix and SRT. A missing recitation recording blocks the render only when the project requires recordings.
- **Placeholders.** Without a key (or when a workspace picks placeholders), image, speech, sound, music and render jobs return placeholders, so the full loop runs end to end and each thread says why. Press **Run** in a thread to do one pass.

Not built yet: dubbed and subtitled versions in other languages, burned-in on-screen text, real multi-step agents, code signing and auto-update.

## How the app is put together

- **Electron** (`electron/main.ts`) opens the window and starts the backend as a utility process. It makes a new secret at every launch; the window opens `/__launch?k=<secret>`, which sets an HttpOnly cookie, and the backend refuses any request without it. The window only grants microphone access, and only to Noor's own pages. Links to other sites open in the default browser.
- **Window:** the system title bar and window controls follow the app's theme (the page reports it through a small preload bridge, `electron/preload.ts`, and the window opens in the last theme used). macOS gets a full menu bar (Settings, Command Menu, Toggle Sidebar, Edit, Window); on Windows the window has no menu bar. The fonts ship with the app (`src/client/styles/fonts.css`), so nothing is fetched from Google Fonts and the app looks the same offline.
- **Backend** (`src/server`) runs the Hono API (`src/api`) and serves the built React app on `127.0.0.1`.
- **Database:** PGlite, Postgres compiled to WebAssembly, in the app's data folder (`database/` under Electron's user data folder). Migrations in `db/migrations` run at start and are recorded in `schema_migrations`. The API reaches it with postgres.js over a private socket (an owner-only Unix socket on macOS, a named pipe on Windows), never a network port.
- **Media:** files under `Documents/Noor/media`, at the same path as their storage key (`ws/<workspace>/<project>/<kind>/<asset>.<ext>`). The `assets.r2_key` column holds that key.
- **Build:** `scripts/build.mjs` writes `dist/` (React app), `dist-server/` (the backend as one ES module plus PGlite's WebAssembly files) and `dist-electron/` (the main process). The packaged app needs no `node_modules`, so every package is a dev dependency.

## Develop

You need Node 22 or later. No database install is needed.

```sh
npm install
npm run build:guide  # CMake and C++17, required for native rehearsal and packaging
npm run dev          # backend on 127.0.0.1:8787 and the app on http://127.0.0.1:5173
npm run dev:reset    # the same, starting again from the sample data
npm run dev:fresh    # the same, starting again from an empty database (the first-run screen)
npm run app          # build, then open the desktop app
```

Development data lives in `.noor-dev/`. In development (`AUTH_MODE=dev`) you can act as another seed user by setting `localStorage['noor-dev-user']` to a seed email: `maryam@example.com` is an editor in Al Noor Studio and a viewer in Tidewater Tales; `yusuf@example.com` and `hana@example.com` are editors. The desktop app (`AUTH_MODE=local`) ignores that and always acts as the workspace owner on this computer.

## Tests

```sh
npm run typecheck
npm test             # rules, database guards and upgrades, API and the desktop backend, on an in-memory PGlite
npm run build && npm run test:studio  # Chrome and Electron with disposable data, including native guide and handovers
npm run dev:reset    # then, in another shell:
npm run test:e2e     # browser smoke test with Playwright; screenshots in test-output/
npm run build && npm run test:app   # the desktop app itself (on Linux without a display: xvfb-run -a node test/e2e/app.mjs)
```

Run `npm run build:guide` before `test:studio`. Have FFmpeg and Chrome or Playwright Chromium installed. The studio suite uses simulated microphones, captures only the app, and hides the development Electron window. Append `-- --browser-only` or `-- --desktop-only` to select one suite. On Linux without a display, use `xvfb-run -a npm run test:studio`.

Set `TEST_DATABASE_URL` to run `npm test` against another local Postgres instead. The render test runs a real render when `ffmpeg` is on the PATH and is skipped otherwise.

## FFmpeg

The app ships its own FFmpeg in `Resources/ffmpeg` (passed to the backend as `NOOR_FFMPEG`): an LGPL build, with no x264 or other GPL parts, that encodes H.264 with the system's own encoder (VideoToolbox on a Mac, Media Foundation on Windows). CI makes it before packaging, into `vendor/ffmpeg` (not committed):

- macOS: `scripts/ffmpeg/build-macos.sh` builds it for Apple silicon and Intel and joins them into one universal binary (needs `nasm` and `gnupg`).
- Windows: `scripts/ffmpeg/build-windows.sh` builds one static `ffmpeg.exe` with MSYS2's UCRT64 compiler (CI sets MSYS2 up).

Both build the same FFmpeg release from source (`scripts/ffmpeg/source.sh` names the version). The source is used only if FFmpeg's release signing key signed it: the key's fingerprint is pinned in that file, so a changed tarball, signature or key stops the build. Each writes the licence and the exact source next to the binary. In development, and in a build without `vendor/ffmpeg`, Noor uses the `ffmpeg` on the PATH. The renderer picks the first video encoder that works on the computer (`h264_videotoolbox`, `h264_mf`, `libx264`, `libopenh264`, then `mpeg4`).

## Build installers

```sh
npm run dist:mac     # .dmg for Apple silicon and Intel (on a Mac)
npm run dist:win     # Windows installer (.exe)
npm run dist:linux   # AppImage, for testing
```

Installers go to `release/`. The **Desktop app** workflow on GitHub Actions runs the tests on Linux and Windows, builds the macOS and Windows installers, smoke-tests each packaged app, and keeps the installers as run artifacts for 14 days.

### Releases

Each version is published on the repository's **Releases** page with its installers. To make one, set `version` in `package.json` (a version with a suffix such as `0.1.0-beta.1` is marked as a pre-release), then either push the tag `v<version>` or run the **Desktop app** workflow by hand with **release** ticked. The workflow builds and smoke-tests both installers as usual, then publishes the release `v<version>` with the `.dmg` files and the Windows `.exe` attached. Running it again for the same version replaces the installers.

Without signing credentials the builds are not trusted by the system yet, so the first launch shows a warning:

- **macOS** (the app is ad-hoc signed): open Noor once and choose Done, then go to System Settings, Privacy and Security, and choose Open Anyway. Use `Noor-<version>-mac-arm64.dmg` on Apple silicon and `-mac-x64.dmg` on Intel. If macOS ever says Noor "is damaged", the signature is broken: delete that copy and install a new build (CI checks the signature of each .dmg with `codesign --verify --deep --strict`).
- **Windows:** choose More info, then Run anyway.

To remove the macOS warning, add an Apple Developer ID to the `release-signing` environment's secrets, not the repository secrets (`MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; see `.github/workflows/desktop.yml`). Release builds then sign with the hardened runtime and notarize. Windows needs a code signing certificate or signing service.

## Accounts and keys

Settings, Accounts (`src/server/accounts`) has four connections. The first one connected is used, unless the person picks one.

- **Claude Code on this computer.** Noor finds the person's own `claude` (PATH, the usual install folders, or a path they set), reads `claude auth status --json`, and for signing in opens a terminal that runs Claude Code's own `claude auth login`. Prompts run through the Claude Agent SDK with `pathToClaudeCodeExecutable`, no tools, no settings files and no saved session. Noor never reads or stores Claude Code's tokens, and it is only used after the person turns it on. Before Noor goes to other creators, Anthropic's written OK is needed for using Claude plans this way.
- **Anthropic API key.** Checked by listing models, then used with `claude-opus-5-5`, explicit effort, and server-side fallback (`fallbacks: "default"`).
- **Continue with ChatGPT.** OpenAI's Sign in with ChatGPT for open-source, locally run apps, with ChatGPT plan usage: dynamic client registration, PKCE, a loopback callback on `127.0.0.1`, the ID token checked against OpenAI's keys and our nonce, rotating refresh, and revocation on sign-out. Calls use the Responses API with `store: false` and `stream: true`. Text only (no image generation or audio), for Plus and Pro plans.
- **OpenAI API key.** Checked by listing models, then used with the same Responses call.

Keys and sign-in tokens are sealed (AES-256-GCM) in `secrets.json` in the app's user data folder. The sealing key is kept by the system keychain through Electron's `safeStorage` (Keychain on macOS, DPAPI on Windows) and reaches the backend over its private message port, never the environment, so programs the backend starts (such as Claude Code) never see it. `npm run dev` uses a development key file in `.noor-dev/` instead.

## Media providers

Settings, Media providers (`src/server/media.ts`) keeps two keys of its own, sealed the same way: Google Gemini (checked by listing one model) and ElevenLabs (checked by reading the plan; a key limited to some permissions is checked by listing voices). OpenAI images use the OpenAI API key from Settings, Accounts; a ChatGPT sign-in cannot make images. Checks and the voice list are kept in `media.json`. Each workspace's choices live in `workspaces.default_models.media`.

| Kind | Provider and API | Models offered | List price (Dec 2026) |
| --- | --- | --- | --- |
| Images | Gemini Interactions API (`POST /v1beta/interactions`, up to 14 reference images) | Nano Banana 2.1 (default), Nano Banana 2 Lite, Nano Banana Pro | $0.034 to $0.134 an image |
| Images | OpenAI Image API (`/v1/images/generations`, `/v1/images/edits` with references) | GPT Image 2.6 Flare, Sunburst | about $0.04 to $0.05 an image |
| Narration | ElevenLabs text to speech with timestamps | v4 (default), v4 Turbo, v3, Multilingual v2, Flash v2.5 | $0.04 to $0.08 per 1,000 characters |
| Ambience and effects | ElevenLabs Sound Effects (`/v1/sound-generation`, looping beds) | Sound Effects v3 | $0.12 a minute |

Every provider sits behind `src/api/providers/types.ts` and `registry.ts` picks one per job. OpenAI's `/v1/audio/speech` models are not used: they shut down on 2027-01-06. Tests run all three against local fakes (`test/fakes.ts`).

## Layout

```
electron/             Electron main process
src/server/           desktop backend: database, media files, HTTP and launch secret, accounts, media keys and secrets
src/api/              Hono API, job layer, coordinator, thread runner, providers
src/shared/           domain constants, rules and the job policy (used by the API and the app)
src/client/           React app: shell, views, design system
db/migrations/        schema, triggers and guards, and the platform agents
db/seed/              sample data (three example projects across two workspaces), offered on first run
build/                app icon and macOS entitlements
scripts/              build, dev server, SQL helpers
test/                 vitest tests, browser and desktop smoke tests
```

## Licence

Noor's own code is under the [MIT licence](LICENSE). The parts it uses keep their own licences:

- **Icons:** Lucide, under the ISC and MIT licences in [`licenses/lucide.txt`](licenses/lucide.txt).
- **FFmpeg:** an LGPL build, with its licence and exact source next to the binary in the app.
- **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`): Anthropic's own terms, not an open-source licence.
- **Other npm packages and the fonts:** the licence in each package.
