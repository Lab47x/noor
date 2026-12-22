# Noor Docs

The user guide for the Noor desktop app, served at **https://noor.labmise.com/docs**.

Pages are Markdown files in `content/`. A small Node script (`build.mjs`) turns them into a static site in `dist/`, styled with the app's own design tokens and icons, and a Cloudflare Worker serves it.

```sh
cd docs
npm install
npm run dev      # build, serve on http://127.0.0.1:4321/docs/ and rebuild on every change
npm run build    # write dist/ and check every link and anchor (fails on a broken one)
```

## Write a page

1. Add `content/<section>/<page>.md` with front matter:

   ```md
   ---
   title: Narration
   description: One or two sentences. Shown under the title, in search results and in link previews.
   badge: Coming soon   # optional: marks the whole page as not built yet
   ---
   ```

2. Add the page to `nav` in `site.mjs`. The build refuses pages that aren't in the navigation.
3. Link to other pages with their full path: `[Threads](/docs/projects/threads/)`, or `/docs/projects/threads/#run-pause-and-resume` for a heading. The build checks every link and anchor.

### Writing style

- Plain words and short sentences. Say what the reader does, in the order they do it.
- Name buttons and menus exactly as the app does, in bold: **Ask for changes**, **Settings › Accounts**.
- Describe what is built. Mark anything not built yet with `{soon}` and say what arrives with the first release. Never promise dates.
- Noor has no content rules of its own. Describe rules as something the reader sets, and never suggest which ones they should pick.
- Screenshots show the sample data's owner as "Sam". No real names, keys or private paths.

### Extras on top of Markdown

| Write | Get |
| --- | --- |
| `> [!NOTE] Title` (also `TIP`, `WARNING`, `RULE`, `SOON`) | A callout box. The first line is its title. |
| `:::steps` … `:::` with a `###` heading per step | Numbered steps. |
| `:::cards` … `:::` around a list of `- [Title](/docs/…) Description` | Link cards. |
| `![Alt text](/docs/img/name.webp "Caption")` | A screenshot that enlarges on click. |
| `{kbd:Mod+K}` | Keys: ⌘ on a Mac, Ctrl on Windows. `{kbd:G} then {kbd:I}` for sequences. |
| `{os:Mac text\|Windows text}` | Text that follows the Mac and Windows switch, shown at the top of pages that use it. |
| `{icon:play}` | An icon from the app (Lucide subset). |
| `{state:review}` or `{state:done\|Connected}` | A status with its symbol. |
| `{soon}` | A "Coming soon" badge. |
| `Term` then `: Definition` on the next line | A definition list (the glossary). |

## Screenshots

Pictures in `public/img/` are photographs of the real app with its sample data. To retake them, start a fresh dev app from the repository root, then run the script:

```sh
npm run dev:reset                                   # in one shell, from the repository root
node docs/scripts/screenshots.mjs                   # all of them
node docs/scripts/screenshots.mjs inbox storyboard  # or only some
```

The first run also makes **The Lantern Market** (LM) in the Tidewater workspace, with placeholder pictures and sound and one render, for the script import, scene player and Renders pictures. It sets Tidewater's media to **Placeholders (free)** and reads the script by its layout, so it never calls a paid provider or a model. It takes about a minute.

The welcome screen needs an empty app instead. Stop the dev app, then run `npm run dev:fresh` and `node docs/scripts/screenshots.mjs welcome`. Stop the dev app with its backend afterwards (`npm run dev:reset` brings the sample data back).

The script saves WebP files at twice their display size and records their sizes in `public/img/manifest.json`, which the build needs. It uses the browser at `CHROME_PATH` when that is set.

## Deploy

The site is the `noor-docs` Worker with static assets (`wrangler.jsonc`). `assets.base_path` serves `dist/` at `/docs/` (needs Wrangler 4.148 or later), and `worker.js` answers everything else on the host: missing docs pages get the 404 page, and `/` redirects to `/docs/`.

`noor.labmise.com` is set as a Worker **custom domain**, so Cloudflare creates its DNS record and certificate on the first deploy. The `labmise.com` zone must be in the same Cloudflare account as the deploy token. If the host later gets a site of its own, replace the custom domain with a route for `noor.labmise.com/docs*`.

**From GitHub (recommended).** `.github/workflows/docs.yml` builds and checks the docs on every pull request that touches them. On `main` it also deploys, once these secrets exist in the repository's `docs-production` environment (Settings, Environments, with deployment branches limited to `main`), not as repository secrets:

- `CLOUDFLARE_API_TOKEN`: a token with **Workers Scripts: Edit** for the account, and **Workers Routes: Edit** and **DNS: Edit** for the `labmise.com` zone.
- `CLOUDFLARE_ACCOUNT_ID`: the ID of the account that holds `labmise.com`.

Without them the workflow builds and checks, and skips the deploy.

**From a computer.**

```sh
cd docs
npx wrangler login
npm run deploy
```

`npm run preview` runs the Worker locally with `wrangler dev` before you deploy.
