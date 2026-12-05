-- Development seed: two example workspaces that show the platform is creator-agnostic.
--   Al Noor Studio  : narrated Quran stories (example preset modelled on the reference episode)
--   Tidewater Tales : an original fiction short with generated music and full depiction
-- Everything here is sample content. Recitation lines carry only a verse reference, never verse text.
-- Run on an empty database after the migrations (npm run db:seed). Not for production branches.

INSERT INTO users (email, display_name, initials, color) VALUES
  ('abu@example.com',    'Abu',    'AB', '#d8973c'),
  ('maryam@example.com', 'Maryam', 'MR', '#5fb3a1'),
  ('yusuf@example.com',  'Yusuf',  'YU', '#7d8fe0'),
  ('hana@example.com',   'Hana',   'HA', '#c879a8');

INSERT INTO workspaces (slug, name, initials, color, plan, monthly_budget_usd, default_models) VALUES
  ('al-noor-studio', 'Al Noor Studio',  'AN', '#e5a03c', 'studio',  3000, '{"llm":"claude-sonnet-5-5","coordinator":"claude-opus-5-5","image":"stub-image-v1","video":"stub-video-v1","speech":"stub-speech-v1"}'),
  ('tidewater',      'Tidewater Tales', 'TT', '#9b8ae6', 'creator', 400,  '{"llm":"claude-sonnet-5-5","coordinator":"claude-opus-5-5","image":"stub-image-v1","video":"stub-video-v1","speech":"stub-speech-v1","music":"stub-music-v1"}');

INSERT INTO workspace_members (workspace_id, user_id, role)
SELECT w.id, u.id, m.role
FROM (VALUES
  ('al-noor-studio', 'abu@example.com', 'owner'),
  ('al-noor-studio', 'maryam@example.com', 'editor'),
  ('al-noor-studio', 'yusuf@example.com', 'editor'),
  ('al-noor-studio', 'hana@example.com', 'editor'),
  ('tidewater', 'abu@example.com', 'owner'),
  ('tidewater', 'maryam@example.com', 'viewer')
) AS m(ws, email, role)
JOIN workspaces w ON w.slug = m.ws
JOIN users u ON u.email = m.email;

-- ---------------------------------------------------------------- rule presets

INSERT INTO rule_presets (workspace_id, slug, name, description, is_default, rules)
SELECT w.id, p.slug, p.name, p.description, p.is_default, p.rules::jsonb
FROM (VALUES
  ('al-noor-studio', 'narrated-quran-story', 'Narrated Quran story',
   'Example preset modelled on the reference episode: a narrator tells everything and sources are reviewed.', true,
   '{"depiction_default":"no_face","depiction_notes":["Prophets appear only as light.","Companions are never shown.","Other people: no face unless their character sheet says otherwise."],"music":"none","source_review":{"enabled":true,"approvers":["Hana (scholar)","Abu"]},"gates":["sources","script_lock","cast_style","board","final"],"narration_only":true,"lip_sync":false}'),
  ('al-noor-studio', 'open-fiction', 'Open fiction',
   'For original stories. Everything is allowed unless you add a rule.', false,
   '{"depiction_default":"full","depiction_notes":["Full depiction for every character, faces and lip sync included."],"music":"generated","source_review":{"enabled":false,"approvers":[]},"gates":["script_lock","cast_style","final"],"narration_only":false,"lip_sync":true}'),
  ('tidewater', 'open-fiction', 'Open fiction',
   'For original stories. Everything is allowed unless you add a rule.', true,
   '{"depiction_default":"full","depiction_notes":["Full depiction for every character, faces and lip sync included."],"music":"generated","source_review":{"enabled":false,"approvers":[]},"gates":["script_lock","cast_style","final"],"narration_only":false,"lip_sync":true}'),
  ('tidewater', 'documentary', 'Documentary',
   'Narrator-led. Every claim is checked against sources before the script locks.', false,
   '{"depiction_default":"full","depiction_notes":["Real people only from licensed footage or stills."],"music":"imported","source_review":{"enabled":true,"approvers":["Editor"]},"gates":["sources","script_lock","final"],"narration_only":true,"lip_sync":false}')
) AS p(ws, slug, name, description, is_default, rules)
JOIN workspaces w ON w.slug = p.ws;

-- ---------------------------------------------------------------- platform agents

INSERT INTO agent_definitions (workspace_id, slug, name, abbrev, color, thread_type, model, description, system_prompt, tools, memory_access, default_budget_usd) VALUES
  (NULL, 'coordinator', 'Coordinator', 'Co', '#e5a03c', NULL, 'claude-opus-5-5',
   'Talks with you, opens threads, routes follow-ups and keeps project memory.',
   'You run one story project. Break requests into threads, one job per thread, and pick the agent that fits. Route follow-ups to the thread already on that work. Read thread reports, not every step. Only you write bible files in project memory, and only after a person approves. Never lock a script or publish without a person''s approval. Never generate Quran recitation of any kind; if a recitation line has no recording, ask a person to record or upload one.',
   '{threads.create,threads.message,memory.read,memory.write,decisions.ask}', 'read_write', 0),
  (NULL, 'researcher', 'Researcher', 'Rs', '#c879a8', 'research', 'claude-sonnet-5-5',
   'Runs only when a project turns on source review. Checks every line, prompt and caption against the approved sources.',
   'Check each line against the approved sources. You never resolve your own flags: put them to a person as a decision.',
   '{sources.read,memory.read,scripts.comment,decisions.ask}', 'read', 2),
  (NULL, 'screenwriter', 'Screenwriter', 'Sw', '#d8973c', 'script', 'claude-sonnet-5-5',
   'Writes the script: scenes and lines, from the sources and the project instructions.',
   'Follow the project rules. When narration_only is on, nobody speaks on screen. Mark every line with the source it rests on. Never type verse text: recitation lines carry only a reference.',
   '{sources.read,memory.read,scripts.write}', 'read', 3),
  (NULL, 'casting', 'Casting director', 'Cd', '#b98be0', 'cast_style', 'claude-sonnet-5-5',
   'Makes character sheets, location references and style frames for the library.',
   'Every sheet follows the character''s depiction rule. No face means back view, hoods or distance in every pose. Light only means no figure at all.',
   '{image.generate,refs.write,memory.read}', 'read', 6),
  (NULL, 'voice', 'Voice director', 'Vd', '#5fb3a1', 'voice', 'claude-sonnet-5-5',
   'Voices narration and dialogue, times each line, and checks that every recitation line has a recording.',
   'Voice narration and dialogue lines only. Recitation is never generated: list recitation lines with no recording and ask a person to record or upload them.',
   '{speech.generate,align,memory.read,decisions.ask}', 'read', 4),
  (NULL, 'storyboard', 'Storyboard artist', 'Sb', '#7d8fe0', 'storyboard', 'claude-sonnet-5-5',
   'Breaks a locked scene into shots and generates keyframes with locked style and character references.',
   'One thread per scene. Give each shot a camera move and a duration from the narration timing. Generate four candidates per shot. A person picks.',
   '{storyboard.write,image.generate,refs.read}', 'read', 5),
  (NULL, 'reviewer', 'Continuity reviewer', 'Rv', '#9aa3b5', 'continuity', 'claude-haiku-5-5',
   'Scores keyframes and clips against the depiction rules, style and continuity notes.',
   'Score each frame against the character depiction rules and continuity.md. At most two retries, then ask a person.',
   '{image.inspect,memory.read,decisions.ask}', 'read', 1),
  (NULL, 'animator', 'Animator', 'An', '#e07d7d', 'animation', 'claude-sonnet-5-5',
   'Turns approved keyframes into motion: camera moves for stills, image-to-video for animation.',
   'Animate only approved keyframes. Stop after two failed attempts and ask a person.',
   '{video.generate,refs.read}', 'read', 8),
  (NULL, 'sound', 'Sound designer', 'Sd', '#55a7e8', 'sound', 'claude-sonnet-5-5',
   'Builds ambience and spot effects to match the script and timing.',
   'Nothing sits under a recitation line. Follow the project music setting.',
   '{sfx.generate,memory.read}', 'read', 3),
  (NULL, 'composer', 'Composer', 'Cm', '#c9b04a', 'music', 'claude-sonnet-5-5',
   'Writes or places music, only when the project turns generated or imported music on.',
   'Check the project music setting first. None means no music. Imported means use only tracks a person uploaded. Generated means you may generate.',
   '{music.generate,memory.read}', 'read', 4),
  (NULL, 'localizer', 'Localizer', 'Lo', '#4fa3a5', 'localization', 'claude-sonnet-5-5',
   'Translates subtitles and narration and voices dubbed narration per language.',
   'Translate narration and on-screen text. Verse subtitles come from the licensed translation in the source pack, never from you.',
   '{translate,speech.generate,memory.read}', 'read', 4),
  (NULL, 'editor', 'Editor', 'Ed', '#d77a5a', 'edit', 'claude-sonnet-5-5',
   'Assembles the timeline, mixes, captions and renders one MP4 per language.',
   'Assemble from approved assets only. A missing recitation recording blocks the render.',
   '{timeline.write,render,memory.read}', 'read', 5);

-- ---------------------------------------------------------------- libraries

INSERT INTO styles (workspace_id, name, description, token, palette, rules)
SELECT w.id, s.name, s.description, s.token, s.palette::text[], s.rules
FROM (VALUES
  ('al-noor-studio', 'Noor anime v2', 'Hand-drawn anime stills, cinematic light, painterly skies.', '@noor_anime_v2',
   '{#e5a03c,#3a4256,#8b6f4e,#20242f}', 'Camera: push in, pull out or pan, never more than 8% scale over a shot.'),
  ('tidewater', 'Storm painterly', 'Painterly 2D animation, warm amber inside the lighthouse, cold slate sea outside.', '@storm_paint_v1',
   '{#4fa3a5,#2b3440,#d8a45a,#0f1418}', 'Keep the interior warm and the sea cold.')
) AS s(ws, name, description, token, palette, rules)
JOIN workspaces w ON w.slug = s.ws;

INSERT INTO voices (workspace_id, name, provider, provider_voice_id, design_prompt, languages, words_per_minute, consent_note)
SELECT w.id, v.name, 'stub', v.pid, v.prompt, v.langs::text[], v.wpm, v.consent
FROM (VALUES
  ('al-noor-studio', 'Idris', 'stub-idris', 'Warm, unhurried male narrator, mid-range.', '{en}', 148, 'Designed voice, no real person cloned.'),
  ('al-noor-studio', 'Layla', 'stub-layla', 'Calm female narrator for Arabic narration.', '{ar}', 140, 'Designed voice, no real person cloned.'),
  ('tidewater', 'Maren', 'stub-maren', 'Weathered woman in her forties, steady and low.', '{en}', 155, 'Designed voice, no real person cloned.'),
  ('tidewater', 'Ilse', 'stub-ilse', 'Girl of ten, bright and quick.', '{en}', 165, 'Designed voice, no real person cloned.')
) AS v(ws, name, pid, prompt, langs, wpm, consent)
JOIN workspaces w ON w.slug = v.ws;

INSERT INTO characters (workspace_id, slug, name, name_native, role, visual_description, wardrobe, depiction, depiction_rules, token, palette)
SELECT w.id, c.slug, c.name, c.native, c.role, c.look, c.wardrobe::text[], c.dep, c.rules::text[], c.token, c.palette::text[]
FROM (VALUES
  ('al-noor-studio', 'youths', 'The youths of the cave', 'الفتية', 'Protagonists',
   'A small group of young men in wool cloaks.', '{"Wool cloaks in muted indigo and undyed brown, hoods up when travelling.","Late Roman town clothing under the cloaks."}',
   'no_face', '{"No face: back view, silhouette or hooded at a distance in every shot.","Keep their number unknown (18:22): never frame a countable group."}',
   '@youths_back', '{#3a4256,#8b6f4e,#d9c39a,#20242f}'),
  ('al-noor-studio', 'dog', 'The dog', 'الكلب', 'Companion',
   'Lean, sandy coat, darker muzzle.', '{}',
   'full', '{"May be shown fully.","Never named in narration."}',
   '@dog_ref', '{#8a6a48,#c9a77c,#2b2620,#e8dcc6}'),
  ('al-noor-studio', 'king', 'The king', 'الملك', 'Antagonist',
   'Seen only as a cast shadow on palace walls.', '{}',
   'silhouette', '{"Silhouette only, as a shadow on palace walls."}',
   '@king_shadow', '{#1b1b24,#6b3a3a,#b08d57,#0e0e12}'),
  ('al-noor-studio', 'seller', 'The food seller', 'البائع', 'Townsperson',
   'Middle-aged, apron, stall of bread and dates.', '{}',
   'full', '{"May be shown fully."}',
   '@seller', '{#6b4f37,#d7b98a,#3d5a4a,#efe3cc}'),
  ('al-noor-studio', 'garden-owner', 'Owner of the two gardens', 'صاحب الجنتين', 'Lead',
   'Rich robes in deep red with gold trim. Stylised three-quarter view.', '{}',
   'full', '{"May be shown. Keep expressions restrained."}',
   '@owner_ref', '{#7a2f3a,#d4a648,#f1e2c2,#2c1d1d}'),
  ('tidewater', 'maren', 'Maren', '', 'Lighthouse keeper',
   'A woman in her forties, oilskin coat, grey braid.', '{"Oilskin coat, wool jumper, boots."}',
   'full', '{}', '@maren', '{#2b3440,#d8a45a,#8a9aa8,#0f1418}'),
  ('tidewater', 'ilse', 'Ilse', '', 'Her daughter',
   'A girl of ten, red scarf, quick and curious.', '{"Red scarf, oversized jumper."}',
   'full', '{}', '@ilse', '{#b5483f,#d8a45a,#e8e1d4,#2b3440}')
) AS c(ws, slug, name, native, role, look, wardrobe, dep, rules, token, palette)
JOIN workspaces w ON w.slug = c.ws;

UPDATE characters SET voice_ids = jsonb_build_object('en', (SELECT id FROM voices WHERE name = 'Maren')) WHERE slug = 'maren';
UPDATE characters SET voice_ids = jsonb_build_object('en', (SELECT id FROM voices WHERE name = 'Ilse')) WHERE slug = 'ilse';

INSERT INTO locations (workspace_id, name, description)
SELECT w.id, l.name, l.description
FROM (VALUES
  ('al-noor-studio', 'The city', 'Late Roman hill town, temple steps, colonnaded streets.'),
  ('al-noor-studio', 'The cave', 'Mountainside cave; the sun passes the entrance and never falls on the sleepers.'),
  ('tidewater', 'The lighthouse', 'Stone tower on a rock, a warm lamp room above a cold sea.')
) AS l(ws, name, description)
JOIN workspaces w ON w.slug = l.ws;

-- ---------------------------------------------------------------- projects

INSERT INTO projects (workspace_id, key, name, name_native, description, source_note, color, mode, status,
                      target_duration_s, aspect_ratio, source_language, dub_languages, subtitle_languages,
                      style_id, rule_preset_id, rule_overrides, budget_usd, instructions, lead_user_id, target_date, created_by)
SELECT w.id, p.key, p.name, p.native, p.description, p.source, p.color, p.mode, p.status,
       p.dur, '16:9', p.src_lang, p.dubs::text[], p.subs::text[],
       (SELECT id FROM styles s WHERE s.workspace_id = w.id LIMIT 1),
       (SELECT id FROM rule_presets rp WHERE rp.workspace_id = w.id AND rp.slug = p.preset),
       p.overrides::jsonb, p.budget, p.instructions,
       (SELECT id FROM users WHERE email = p.lead), p.target::date,
       (SELECT id FROM users WHERE email = 'abu@example.com')
FROM (VALUES
  ('al-noor-studio', 'CAVE', 'The Sleepers of the Cave', 'أصحاب الكهف',
   'Narrator-led episode in hand-drawn anime stills with slow camera moves. Nobody speaks on screen. Recitation from recordings, Arabic narration with dubs, subtitles in many languages.',
   'Surah al-Kahf 18:9–26', '#e5a03c', 'stills_audio', 'production', 390, 'ar',
   '{en,ur,id,tr,bn,ms,fr,es,ha}', '{ar,en,ur,id,tr,bn,ms,fr,es,ha,de,it,ru,fa,sw,so,ps,zh}',
   'narrated-quran-story', '{}', 420.00,
   'Nobody speaks on screen; a narrator tells everything. Follow rules.md on every frame: the youths never show a face and their number stays unknown. Ask before a thread goes over its budget.',
   'abu@example.com', '2026-12-19'),
  ('al-noor-studio', 'GRDN', 'The Two Gardens', 'صاحب الجنتين',
   'Fully animated parable. Looping environment animation, two characters in stylised three-quarter view.',
   'Surah al-Kahf 18:32–44', '#5fb37a', 'animation', 'storyboarding', 240, 'ar',
   '{en,ur,id,tr,bn,ms,fr,es,ha}', '{ar,en,ur,id}',
   'narrated-quran-story', '{"source_review":{"enabled":true,"approvers":["Hana (scholar)"]}}', 600.00,
   'Animation mode: image-to-video from approved keyframes only. Keep the two men small in frame and their expressions restrained.',
   'yusuf@example.com', '2027-01-09'),
  ('tidewater', 'LHK', 'The Lighthouse Keeper', '',
   'An original short: a keeper and her daughter keep the light burning through one long storm. The characters speak on screen and the score is generated.',
   'Original story', '#4fa3a5', 'animation', 'scripting', 420, 'en',
   '{es,de}', '{en,es,de}',
   'open-fiction', '{}', 240.00,
   'Two speaking characters with lip-synced dialogue. Keep the lighthouse interior warm and the sea cold. Music: sparse piano and low strings, never over dialogue.',
   'abu@example.com', '2027-02-06')
) AS p(ws, key, name, native, description, source, color, mode, status, dur, src_lang, dubs, subs, preset, overrides, budget, instructions, lead, target)
JOIN workspaces w ON w.slug = p.ws;

INSERT INTO project_cast (project_id, character_id)
SELECT p.id, c.id FROM projects p JOIN characters c ON c.workspace_id = p.workspace_id
WHERE (p.key = 'CAVE' AND c.slug IN ('youths','dog','king','seller'))
   OR (p.key = 'GRDN' AND c.slug IN ('garden-owner'))
   OR (p.key = 'LHK'  AND c.slug IN ('maren','ilse'));

-- ---------------------------------------------------------------- memory

INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, updated_by_user_id, approved_by_user_id)
SELECT w.id, NULL, m.path, m.content, 'user', u.id, NULL
FROM (VALUES
  ('house-style.md', E'# House style\n\nEvery Al Noor title shares these rules. Projects inherit them and can add stricter ones.\n\n- Hand-drawn anime look, cinematic light, painterly skies.\n- Narrator-led: nobody speaks on screen.\n- Calm pacing. A shot is never shorter than 4 seconds.'),
  ('rules.md', E'# Workspace rules\n\n- Prophets appear only as light: never a face, a figure or a silhouette.\n- Verse text and translations come from the source pack only. Agents never type them.\n- Music: none (preset Narrated Quran story). Projects may override it.\n\n## Platform rule, fixed for every project\n- AI never generates Quran recitation. Each recitation line takes a recording made in the app or uploaded.')
) AS m(path, content)
CROSS JOIN workspaces w CROSS JOIN users u
WHERE w.slug = 'al-noor-studio' AND u.email = 'abu@example.com';

INSERT INTO memory_files (workspace_id, project_id, path, content, updated_by_kind, approved_by_user_id)
SELECT p.workspace_id, p.id, m.path, m.content, 'coordinator', (SELECT id FROM users WHERE email = 'abu@example.com')
FROM (VALUES
  ('CAVE', 'MEMORY.md', E'# The Sleepers of the Cave\n\nIndex of this project''s memory. Every thread reads this first, then what its job needs. Threads read; only the coordinator writes, after a person approves.\n\n- `rules.md`: depiction, sound and source rules\n- `style.md`: the look, palettes per scene, camera moves\n- `characters/youths.md`, `characters/dog.md`\n- `continuity.md`: wardrobe, props and time of day per scene\n- `sources.md`: approved text, translations and verse map\n- `decisions.md`: log of approvals'),
  ('CAVE', 'rules.md', E'# Rules\n\nPreset: Narrated Quran story, no overrides.\n\n## Depiction\n- **The youths:** no face. Back view, silhouettes or hooded at a distance.\n- **Their number:** keep it unknown. 18:22 leaves it to Allah, so never frame a countable group.\n- **The dog:** may be shown fully. Never named in narration.\n- **The king:** silhouette only, as a shadow on walls.\n\n## Sound\n- Music: none (from the preset). Ambience, effects and voice only.\n- Nothing sits under a recitation line; 400 ms of silence either side.\n\n## Recitation\n- Never generated. 18:25 and 18:26 still need recordings.'),
  ('CAVE', 'style.md', E'# Style\n\nStyle token `@noor_anime_v2`.\n\n- Golden dusk for the city, cool blue night for the flight, amber shafts in the cave.\n- Camera: push in, pull out or pan, never more than 8% scale over a shot.\n- Subtitles: two lines at most, 42 characters a line.'),
  ('CAVE', 'characters/youths.md', E'# The youths\n\nToken `@youths_back`.\n\n- Wool cloaks in muted indigo and undyed brown, hoods up when travelling.\n- Never a face. The group always runs off frame.'),
  ('CAVE', 'characters/dog.md', E'# The dog\n\nToken `@dog_ref`.\n\n- Lean, sandy coat, darker muzzle.\n- In the cave it lies at the entrance with forelegs stretched (18:18).'),
  ('CAVE', 'continuity.md', E'# Continuity\n\n- Scenes 1 and 2: cloaks clean, hoods up from 1.3 onwards.\n- Scene 3: the light moves from right to left across the entrance; it never falls on the sleepers.\n- Scene 5: one silver coin. It appears only in 5.2.'),
  ('CAVE', 'sources.md', E'# Sources\n\n- Arabic text: the verified text in the source pack.\n- Verse subtitles: the licensed translation for each language in the pack.\n\n## Verse map\n- Scene 1, the city: 18:13–15\n- Scene 2, the flight: 18:10, 18:16\n- Scene 3, the sleep: 18:11, 18:17–18\n- Scenes 4 and 5, waking and the coin: 18:19–20\n- Scene 6, the sign: 18:21, 18:25–26'),
  ('CAVE', 'decisions.md', E'# Decisions\n\n- **Dec 2** · Full film runs 6:30. *Abu*\n- **Dec 3** · The dog is not named in narration. *Researcher, approved by Abu*\n- **Dec 4** · Narrator pace 148 wpm, 400 ms either side of recitation. *Voice director, approved by Abu*'),
  ('LHK', 'MEMORY.md', E'# The Lighthouse Keeper\n\nIndex of this project''s memory. Threads read; only the coordinator writes, after a person approves.\n\n- `rules.md`: preset and overrides\n- `style.md`: the look\n- `decisions.md`'),
  ('LHK', 'rules.md', E'# Rules\n\nPreset: Open fiction, no overrides.\n\n- Depiction: full for every character. Faces and lip sync allowed.\n- Music: generated (turned on in the preset).\n- Source review: off. Scripts go straight to Abu.\n- Gates: script lock, cast and style, final review.'),
  ('LHK', 'style.md', E'# Style\n\n- Painterly 2D animation, warm amber inside the lighthouse, cold slate sea outside.\n- 16:9, mastered at 1920 by 1080.'),
  ('LHK', 'decisions.md', E'# Decisions\n\n- **Dec 1** · Character sheets for Maren and Ilse locked. *Abu*')
) AS m(pkey, path, content)
JOIN projects p ON p.key = m.pkey;

-- ---------------------------------------------------------------- scripts, scenes, lines

INSERT INTO scripts (project_id, version, title, status, language, logline, source_ref)
SELECT p.id, s.version, s.title, s.status, s.lang, s.logline, s.ref
FROM (VALUES
  ('CAVE', 2, 'Narration v2', 'superseded', 'en', 'Young believers flee a city of idols and sleep for centuries in a cave.', '18:9–26'),
  ('CAVE', 3, 'Narration v3', 'in_review',  'en', 'Young believers flee a city of idols and sleep for centuries in a cave.', '18:9–26'),
  ('GRDN', 1, 'Narration v1', 'in_review',  'en', 'A rich man boasts of his gardens; his companion reminds him who gave them.', '18:32–44'),
  ('LHK',  2, 'The night of the storm', 'in_review', 'en', 'A keeper and her daughter keep the light burning through one long storm.', 'Original')
) AS s(pkey, version, title, status, lang, logline, ref)
JOIN projects p ON p.key = s.pkey;

INSERT INTO scenes (script_id, number, title, slug, summary, time_of_day, target_duration_s)
SELECT cs.id, sc.n, sc.title, sc.slug, sc.summary, sc.tod, sc.dur
FROM (VALUES
  ('CAVE', 1, 'The city of idols', 'EXT. THE CITY — DUSK', 'The youths stand firm in a city that bowed to idols.', 'dusk', 60),
  ('CAVE', 2, 'The flight', 'EXT. MOUNTAIN PATH — NIGHT', 'They leave the city and seek refuge in a cave.', 'night', 55),
  ('CAVE', 3, 'The long sleep', 'INT. THE CAVE — YEARS', 'Sleep is cast over them; the sun passes the entrance.', 'day', 70),
  ('CAVE', 4, 'Waking', 'INT. THE CAVE — MORNING', 'They wake and ask how long they stayed.', 'morning', 50),
  ('CAVE', 5, 'The coin', 'EXT. THE CITY — DAY', 'One of them goes down to the city to buy food.', 'day', 60),
  ('CAVE', 6, 'The sign', 'EXT. THE CAVE — DAWN', 'Their story becomes a sign; Allah knows best how long they stayed.', 'dawn', 95),
  ('LHK', 1, 'The lamp room', 'INT. LIGHTHOUSE LAMP ROOM — NIGHT', 'Maren trims the wick while the storm builds.', 'night', 120),
  ('LHK', 2, 'The stairs', 'INT. LIGHTHOUSE STAIRS — NIGHT', 'Ilse carries oil up the stairs when the lamp sputters.', 'night', 150)
) AS sc(pkey, n, title, slug, summary, tod, dur)
JOIN projects p ON p.key = sc.pkey
JOIN current_scripts cs ON cs.project_id = p.id;

INSERT INTO lines (scene_id, ord, kind, speaker_label, speaker_character_id, text, direction, source_ref)
SELECT sc.id, l.ord, l.kind, l.speaker,
       (SELECT c.id FROM characters c WHERE c.slug = l.who),
       l.text, l.direction, l.ref
FROM (VALUES
  ('CAVE', 1, 1, 'narration',  'Narrator', NULL, 'In a city that bowed to idols, a few young men believed in their Lord alone.', 'Calm, measured.', '18:13'),
  ('CAVE', 1, 2, 'recitation', 'Reciter',  NULL, '', 'Recitation from a recording.', '18:13'),
  ('CAVE', 1, 3, 'narration',  'Narrator', NULL, 'They stood firm: their Lord was the Lord of the heavens and the earth.', '', '18:14'),
  ('CAVE', 1, 4, 'narration',  'Narrator', NULL, 'And so they chose to leave.', 'Slower.', '18:16'),
  ('CAVE', 2, 1, 'narration',  'Narrator', NULL, 'They sought refuge in a cave, trusting their Lord to spread His mercy over them.', '', '18:16'),
  ('CAVE', 2, 2, 'recitation', 'Reciter',  NULL, '', 'Recitation from a recording.', '18:10'),
  ('CAVE', 2, 3, 'sfx_cue',    '',         NULL, 'Footsteps on loose gravel, a dog following.', '', ''),
  ('CAVE', 3, 1, 'narration',  'Narrator', NULL, 'Then sleep was cast over them in the cave, for a number of years.', '', '18:11'),
  ('CAVE', 3, 2, 'narration',  'Narrator', NULL, 'The sun, when it rose, inclined away from their cave, and when it set, it passed them by.', '', '18:17'),
  ('CAVE', 3, 3, 'narration',  'Narrator', NULL, 'Their dog lay at the entrance, its forelegs stretched out.', '', '18:18'),
  ('CAVE', 4, 1, 'narration',  'Narrator', NULL, 'Then they woke, and asked one another how long they had stayed.', '', '18:19'),
  ('CAVE', 4, 2, 'narration',  'Narrator', NULL, 'A day, they said, or part of a day.', 'Reported speech.', '18:19'),
  ('CAVE', 5, 1, 'narration',  'Narrator', NULL, 'One of them went down to the city, careful not to be noticed.', '', '18:19'),
  ('CAVE', 5, 2, 'narration',  'Narrator', NULL, 'With their silver coin, he went to find the purest food.', '', '18:19'),
  ('CAVE', 6, 1, 'narration',  'Narrator', NULL, 'So their story was made known, a sign that the promise of Allah is true.', '', '18:21'),
  ('CAVE', 6, 2, 'recitation', 'Reciter',  NULL, '', 'Recitation from a recording. 400 ms of silence either side.', '18:25'),
  ('CAVE', 6, 3, 'recitation', 'Reciter',  NULL, '', 'Recitation from a recording. 400 ms of silence either side.', '18:26'),
  ('CAVE', 6, 4, 'narration',  'Narrator', NULL, 'Allah knows best how long they stayed.', 'Close softly.', '18:26'),
  ('LHK', 1, 1, 'narration',   'Narrator', NULL, 'On the night the storm came, the light at Skerry Point had burned for ninety years.', '', ''),
  ('LHK', 1, 2, 'dialogue',    'Maren', 'maren', 'Hand me the trimmer. And stay away from the glass.', 'Busy, not unkind.', ''),
  ('LHK', 1, 3, 'dialogue',    'Ilse',  'ilse',  'It''s louder than last winter.', 'Half to herself.', ''),
  ('LHK', 1, 4, 'music_cue',   '',      NULL, 'Low strings enter under the wind.', '', ''),
  ('LHK', 2, 1, 'sfx_cue',     '',      NULL, 'The lamp sputters. Wind through the stairwell.', '', ''),
  ('LHK', 2, 2, 'dialogue',    'Maren', 'maren', 'The oil. Ilse, the oil, now.', 'Urgent.', ''),
  ('LHK', 2, 3, 'dialogue',    'Ilse',  'ilse',  'I''ve got it. I''ve got it!', 'Climbing, out of breath.', '')
) AS l(pkey, scene_n, ord, kind, speaker, who, text, direction, ref)
JOIN projects p ON p.key = l.pkey
JOIN current_scripts cs ON cs.project_id = p.id
JOIN scenes sc ON sc.script_id = cs.id AND sc.number = l.scene_n;

-- Existing recordings: one recorded in the app, one licensed import. 18:25 and 18:26 have none yet.
INSERT INTO assets (workspace_id, project_id, kind, role, r2_key, mime_type, duration_ms, language, status, line_id, license, license_credit, created_by, provenance)
SELECT p.workspace_id, p.id, 'audio_recitation', 'recitation', r.key, 'audio/webm', r.ms, 'ar', 'selected', l.id, r.license, r.credit,
       (SELECT id FROM users WHERE email = 'abu@example.com'),
       jsonb_build_object('source', r.source)
FROM (VALUES
  ('18:13', 1, 'seed/recitation-18-13.webm', 9400, 'licensed_import', 'Licensed recitation recording (example credit)', 'imported'),
  ('18:10', 2, 'seed/recitation-18-10.webm', 7800, 'user_recording',  'Recorded in Noor by Abu', 'recorded')
) AS r(ref, scene_n, key, ms, license, credit, source)
JOIN projects p ON p.key = 'CAVE'
JOIN current_scripts cs ON cs.project_id = p.id
JOIN scenes sc ON sc.script_id = cs.id AND sc.number = r.scene_n
JOIN lines l ON l.scene_id = sc.id AND l.kind = 'recitation' AND l.source_ref = r.ref;

-- ---------------------------------------------------------------- shots

INSERT INTO shots (project_id, scene_id, number, description, prompt, camera, duration_ms, motion, status, character_ids)
SELECT p.id, sc.id, s.num, s.descr, s.prompt, jsonb_build_object('move', s.cam), s.ms,
       jsonb_build_object('type', 'ken_burns'), s.status,
       coalesce((SELECT array_agg(c.id) FROM characters c WHERE c.slug = ANY (s.chars::text[])), '{}')
FROM (VALUES
  ('CAVE', 1, '1.1', 'Establishing: the city at dusk.', 'Wide establishing shot, Late Roman hill town at dusk, temple steps with idols in silhouette, warm haze, @noor_anime_v2', 'push', 6000, 'approved', '{}'),
  ('CAVE', 1, '1.2', 'Street of colonnades.', 'Street of colonnades at dusk, townspeople at a distance, lanterns lit, @noor_anime_v2', 'pan-r', 5000, 'approved', '{}'),
  ('CAVE', 1, '1.3', 'The youths leave, seen from behind.', 'The youths from behind on a hill above the town, group partly off frame, @youths_back, @noor_anime_v2', 'static', 5000, 'keyframe', '{youths}'),
  ('CAVE', 2, '2.1', 'Mountain path at night.', 'Mountain path under stars, small figures walking away, a dog following, @youths_back, @dog_ref', 'pan-l', 5000, 'approved', '{youths,dog}'),
  ('CAVE', 2, '2.2', 'Cave mouth at night.', 'Cave mouth at night, faint warm light inside, crescent moon, @noor_anime_v2', 'push', 5000, 'approved', '{}'),
  ('CAVE', 3, '3.1', 'Sleeping figures in the cave.', 'Cave interior, sleeping figures as soft shapes under cloaks, shafts of light, dust in the air', 'push', 6000, 'approved', '{youths}'),
  ('CAVE', 3, '3.2', 'The sun passing the entrance.', 'Mountainside cave at dawn, sun low on the right, light sweeping past the entrance, @noor_anime_v2', 'pan-r', 6000, 'planned', '{}'),
  ('CAVE', 3, '3.3', 'The dog at the entrance.', 'The dog lying at the cave entrance, forelegs stretched, morning light behind, @dog_ref', 'static', 5000, 'planned', '{dog}'),
  ('CAVE', 6, '6.1', 'The cave at dawn, years later.', 'The cave mouth at dawn, overgrown, birds, @noor_anime_v2', 'pull', 6000, 'approved', '{}'),
  ('CAVE', 6, '6.2', 'Hold on the mountain for 18:25.', 'Mountain ridge at sunrise, empty sky, @noor_anime_v2', 'static', 9000, 'approved', '{}'),
  ('CAVE', 6, '6.3', 'Slow pull out for 18:26.', 'Valley below the cave, morning mist, @noor_anime_v2', 'pull', 9000, 'approved', '{}'),
  ('LHK', 1, '1.1', 'The lamp room in the storm.', 'Lamp room at night, rain on the glass, warm lamp, cold sea beyond, @storm_paint_v1', 'push', 7000, 'planned', '{maren}'),
  ('LHK', 1, '1.2', 'Maren and Ilse by the lamp.', 'Maren trimming the wick, Ilse watching from the stairs, @maren, @ilse, @storm_paint_v1', 'static', 6000, 'planned', '{maren,ilse}')
) AS s(pkey, scene_n, num, descr, prompt, cam, ms, status, chars)
JOIN projects p ON p.key = s.pkey
JOIN current_scripts cs ON cs.project_id = p.id
JOIN scenes sc ON sc.script_id = cs.id AND sc.number = s.scene_n;

-- Link the recitation shots to their lines.
UPDATE shots sh SET line_ids = ARRAY[l.id]
FROM lines l JOIN scenes sc ON sc.id = l.scene_id
WHERE sh.scene_id = sc.id AND l.kind = 'recitation'
  AND ((sh.number = '6.2' AND l.source_ref = '18:25') OR (sh.number = '6.3' AND l.source_ref = '18:26'));

-- ---------------------------------------------------------------- threads

INSERT INTO threads (project_id, number, type, title, brief, status, agent_id, model, progress, checklist, budget_usd, wait_reason, started_by_kind, created_at, updated_at)
SELECT p.id, t.n, t.type, t.title, t.brief, t.status, a.id, a.model, t.progress, t.checklist::jsonb, t.budget, t.wait,
       'coordinator', now() - make_interval(mins => t.started), now() - make_interval(mins => t.updated)
FROM (VALUES
  ('CAVE', 9,  'voice', 'Recitation recordings for scene 6', 'Check every recitation line for a recording and ask for any that are missing.', 'waiting_on_you', 'voice', 100,
   '[{"text":"List recitation lines in narration v3","state":"done"},{"text":"Check each line for a selected recording","state":"done"},{"text":"Ask for 18:25 and 18:26","state":"doing"}]', 4, 'Two recitation lines need a recording: 18:25 and 18:26.', 60, 7),
  ('CAVE', 11, 'animation', 'Motion for shot 1.1', 'Camera move for the establishing shot.', 'failed', 'animator', 100,
   '[{"text":"Generate motion","state":"done"},{"text":"Continuity check","state":"done"},{"text":"Retry once","state":"done"}]', 8, 'Faces turned to camera at 00:04 in both takes.', 300, 180),
  ('CAVE', 13, 'voice', 'Narration take 2 at 148 wpm', 'Voice narration v2 with the Idris voice.', 'resolved', 'voice', 100,
   '[{"text":"Voice all narration lines","state":"done"},{"text":"Align word timings","state":"done"}]', 15, '', 1500, 95),
  ('CAVE', 14, 'script', 'Narration for scenes 4 to 6', 'Draft narration for scenes 4 to 6 from 18:19–26.', 'working', 'screenwriter', 38,
   '[{"text":"Read memory and sources","state":"done"},{"text":"Scene 4 narration","state":"doing"},{"text":"Scene 5 narration","state":"todo"},{"text":"Scene 6 narration","state":"todo"},{"text":"Save as narration v3","state":"todo"}]', 60, '', 9, 0),
  ('CAVE', 15, 'storyboard', 'Keyframes for scene 3: the cave at dawn', 'Four candidates each for shots 3.2 and 3.3.', 'working', 'storyboard', 30,
   '[{"text":"Load style and references","state":"done"},{"text":"Four candidates for 3.2","state":"doing"},{"text":"Four candidates for 3.3","state":"todo"},{"text":"Hand over for picking","state":"todo"}]', 120, '', 7, 0),
  ('CAVE', 16, 'sound', 'Soundscape to match narration v3', 'Ambience beds per scene, then spot effects.', 'working', 'sound', 20,
   '[{"text":"Ambience bed per scene","state":"doing"},{"text":"Spot effects","state":"todo"},{"text":"Cue sheet with timecodes","state":"todo"}]', 40, '', 5, 0),
  ('CAVE', 17, 'research', 'Source check for narration v3', 'Check every narration line against the verse map.', 'ready_for_review', 'researcher', 100,
   '[{"text":"Check scenes 1 to 3","state":"done"},{"text":"Check scenes 4 to 6","state":"done"},{"text":"Report flags","state":"done"}]', 2, '', 30, 12),
  ('CAVE', 18, 'localization', 'Subtitles and dubs in 9 languages', 'Translate narration v3 and voice dubbed narration.', 'queued', 'localizer', 0,
   '[]', 4, 'Waits for the script lock.', 9, 9),
  ('CAVE', 19, 'edit', 'Rough cut of scenes 1 to 6', 'Assemble the timeline and render a rough cut.', 'queued', 'editor', 0,
   '[]', 5, 'Waits for keyframes, sound and the recitation recordings.', 9, 9),
  ('GRDN', 6, 'research', 'Source check for narration v1', 'Check narration v1 against 18:32–44.', 'ready_for_review', 'researcher', 100,
   '[{"text":"Check all lines","state":"done"}]', 2, '', 60, 40),
  ('GRDN', 7, 'animation', 'Animate shot 1.1: the gardens in wind', 'Image-to-video from the approved keyframe.', 'working', 'animator', 45,
   '[{"text":"Generate clip","state":"doing"},{"text":"Continuity check","state":"todo"}]', 8, '', 25, 1),
  ('GRDN', 9, 'edit', 'Animatic pass', 'Assemble an animatic with scratch narration.', 'idle', 'editor', 0,
   '[]', 5, 'No narration take exists yet.', 30, 14),
  ('LHK', 3, 'script', 'Script draft v2', 'Revise the storm scenes with tighter dialogue.', 'ready_for_review', 'screenwriter', 100,
   '[{"text":"Revise scene 1","state":"done"},{"text":"Revise scene 2","state":"done"},{"text":"Hand over for review","state":"done"}]', 25, '', 120, 22),
  ('LHK', 4, 'music', 'Score sketch for the storm', 'Sparse piano and low strings, never over dialogue.', 'working', 'composer', 35,
   '[{"text":"Theme sketch","state":"doing"},{"text":"Storm cue","state":"todo"}]', 30, '', 10, 2)
) AS t(pkey, n, type, title, brief, status, agent, progress, checklist, budget, wait, started, updated)
JOIN projects p ON p.key = t.pkey
JOIN agent_definitions a ON a.workspace_id IS NULL AND a.slug = t.agent;

INSERT INTO thread_dependencies (thread_id, depends_on_thread_id)
SELECT t.id, d.id
FROM (VALUES ('CAVE', 18, 14), ('CAVE', 19, 9), ('CAVE', 19, 15), ('CAVE', 19, 16), ('GRDN', 9, 7)) AS x(pkey, n, dep)
JOIN projects p ON p.key = x.pkey
JOIN threads t ON t.project_id = p.id AND t.number = x.n
JOIN threads d ON d.project_id = p.id AND d.number = x.dep;

INSERT INTO thread_events (thread_id, kind, author_kind, author_agent_id, body, data, created_at)
SELECT t.id, e.kind, e.author, CASE WHEN e.author = 'agent' THEN t.agent_id END, e.body, e.data::jsonb,
       now() - make_interval(mins => e.ago)
FROM (VALUES
  ('CAVE', 14, 'system',    'system', 'Coordinator started this thread from your message in the project chat.', '{}', 9),
  ('CAVE', 14, 'tool_call', 'agent',  'memory.read', '{"arg":"MEMORY.md → sources.md, rules.md","result":"3 files"}', 9),
  ('CAVE', 14, 'tool_call', 'agent',  'sources.read', '{"arg":"al-Kahf 18:19–26 · translation pack EN","result":"8 verses"}', 8),
  ('CAVE', 14, 'message',   'agent',  'Scene 4 rests on 18:19. I will keep each line between 14 and 18 words so subtitles fit two lines, and keep the dialogue as reported speech.', '{}', 7),
  ('CAVE', 14, 'output',    'agent',  'scene-4.md', '{"title":"scene-4.md","text":"Then they woke, and asked one another how long they had stayed.\nA day, they said, or part of a day."}', 5),
  ('CAVE', 15, 'system',    'system', 'Coordinator started this thread.', '{}', 7),
  ('CAVE', 15, 'tool_call', 'agent',  'refs.read', '{"arg":"@noor_anime_v2, @dog_ref","result":"2 references"}', 6),
  ('CAVE', 15, 'message',   'agent',  'Shot 3.2 needs the sun low on the right with light passing the entrance, never entering it (18:17). Generating four candidates.', '{}', 5),
  ('CAVE', 16, 'system',    'system', 'Coordinator started this thread.', '{}', 5),
  ('CAVE', 16, 'tool_call', 'agent',  'memory.read', '{"arg":"rules.md#sound","result":"music: none · voice on top"}', 4),
  ('CAVE', 16, 'message',   'agent',  'Building ambience beds per scene first, then spot effects. Nothing will sit under the recitation.', '{}', 3),
  ('CAVE', 9,  'system',    'system', 'Coordinator started this thread.', '{}', 60),
  ('CAVE', 9,  'tool_call', 'agent',  'recordings.check', '{"arg":"narration v3 · 5 recitation lines","result":"2 missing"}', 50),
  ('CAVE', 9,  'flag',      'agent',  'Recitation is never generated. 18:25 and 18:26 have no recording, so I can''t time scene 6. Please record them in the Script view or upload a file.', '{}', 7),
  ('CAVE', 11, 'system',    'system', 'Coordinator started this thread.', '{}', 300),
  ('CAVE', 11, 'job_update','agent',  'Take 1 failed the continuity check: faces turned to camera at 00:04.', '{}', 240),
  ('CAVE', 11, 'job_update','agent',  'Take 2 failed the same check. I stopped after two tries.', '{}', 180),
  ('CAVE', 17, 'system',    'system', 'Coordinator started this thread.', '{}', 30),
  ('CAVE', 17, 'message',   'agent',  'All lines in scenes 1 to 6 rest on the cited verses. Two things need your call.', '{}', 12),
  ('CAVE', 13, 'message',   'agent',  'Take 2 is locked at 148 wpm with 400 ms either side of each recitation.', '{}', 95),
  ('LHK', 3,  'system',    'system', 'Coordinator started this thread.', '{}', 120),
  ('LHK', 3,  'message',   'agent',  'Draft v2 is ready. Source review is off for this project, so it comes straight to you.', '{}', 22),
  ('LHK', 4,  'system',    'system', 'Generated music is on for this project, so the coordinator started the Composer.', '{}', 9),
  ('GRDN', 7, 'system',    'system', 'Coordinator started this thread.', '{}', 25),
  ('GRDN', 9, 'system',    'system', 'Blocked: no narration take exists yet.', '{}', 14)
) AS e(pkey, n, kind, author, body, data, ago)
JOIN projects p ON p.key = e.pkey
JOIN threads t ON t.project_id = p.id AND t.number = e.n;

INSERT INTO decisions (thread_id, gate, question, options, recommended, created_at)
SELECT t.id, d.gate, d.question, d.options::jsonb, d.rec, now() - make_interval(mins => d.ago)
FROM (VALUES
  ('CAVE', 17, NULL, 'Shot 1.3 frames a countable group of youths. What should change?',
   '[{"label":"Recrop so the group runs off frame","consequence":"The storyboard artist reframes 1.3 and keeps the number unknown.","action":"revise"},{"label":"Keep the frame","consequence":"The shot stays as it is, against rules.md.","action":"approve"}]', 0, 12),
  ('CAVE', 17, NULL, 'Line 5.2 hints that the coin was recognised, which comes from commentary, not the verse. Keep it?',
   '[{"label":"Move it to a note","consequence":"The narration keeps only what 18:19 says.","action":"revise"},{"label":"Keep it in narration","consequence":"The line stays as written.","action":"approve"}]', 0, 12),
  ('CAVE', 11, NULL, 'Shot 1.1 failed twice: faces turned to camera. How should it move?',
   '[{"label":"Slow push on the still","consequence":"A Ken Burns push on the approved keyframe. No new generation.","action":"approve"},{"label":"Try image-to-video once more","consequence":"One more take with a stricter prompt, about $1.20.","action":"retry"},{"label":"No motion for this shot","consequence":"The shot holds still for 6 seconds.","action":"approve"}]', 0, 180),
  ('LHK', 3, 'script_lock', 'Lock script draft v2 so voices and boards can start?',
   '[{"label":"Lock the script","consequence":"Draft v2 locks; voice and storyboard threads can start.","action":"approve"},{"label":"Ask for changes","consequence":"The screenwriter revises and the script stays open.","action":"revise"}]', 0, 22)
) AS d(pkey, n, gate, question, options, rec, ago)
JOIN projects p ON p.key = d.pkey
JOIN threads t ON t.project_id = p.id AND t.number = d.n;

INSERT INTO coordinator_messages (project_id, author_kind, author_user_id, body, refs, created_at)
SELECT p.id, m.author, CASE WHEN m.author = 'user' THEN (SELECT id FROM users WHERE email = m.email) END,
       m.body, m.refs::jsonb, now() - make_interval(mins => m.ago)
FROM (VALUES
  ('CAVE', 'user', 'abu@example.com', 'Let''s get scenes 3 to 6 moving. Narration for 4 to 6, keyframes for the cave at dawn, and a soundscape that follows the script. Keep faces hidden.', '[]', 10),
  ('CAVE', 'coordinator', NULL, 'Started three threads in parallel. I queued the rough cut behind the keyframes and sound, and localisation behind the script lock. All of them read rules.md first.', '["CAVE-14","CAVE-15","CAVE-16"]', 9),
  ('CAVE', 'coordinator', NULL, 'CAVE-17 found two issues that need your call: the count of the youths in shot 1.3, and a commentary detail in line 5.2.', '["CAVE-17"]', 2),
  ('CAVE', 'coordinator', NULL, 'CAVE-9 needs two recitation recordings, 18:25 and 18:26. Recitation is never generated, so please record or upload them. The rough cut waits for them.', '["CAVE-9"]', 1),
  ('LHK', 'user', 'abu@example.com', 'Sketch a score for the storm scene. Piano and low strings, nothing busy.', '[]', 9),
  ('LHK', 'coordinator', NULL, 'Generated music is on for this project, so I started the Composer.', '["LHK-4"]', 8)
) AS m(pkey, author, email, body, refs, ago)
JOIN projects p ON p.key = m.pkey;

-- ---------------------------------------------------------------- spend so far (stub jobs)

INSERT INTO jobs (workspace_id, project_id, thread_id, capability, provider, model_id, status, est_cost_usd, cost_usd, attempts, request, line_id, created_at)
SELECT p.workspace_id, p.id, t.id, j.cap, 'stub', j.model, 'succeeded', j.cost, j.cost, 1,
       jsonb_build_object('note', j.note),
       CASE WHEN j.cap = 'speech' THEN (
         SELECT l.id FROM lines l JOIN scenes sc ON sc.id = l.scene_id JOIN current_scripts cs ON cs.id = sc.script_id
         WHERE cs.project_id = p.id AND l.kind = 'narration' ORDER BY sc.number, l.ord LIMIT 1) END,
       now() - interval '1 day'
FROM (VALUES
  ('CAVE', 15, 'image',  'stub-image-v1',  96.00, 'Keyframe candidates, scenes 1 to 3'),
  ('CAVE', 13, 'speech', 'stub-speech-v1', 12.50, 'Narration take 2'),
  ('CAVE', 16, 'sfx',    'stub-sfx-v1',    30.00, 'Ambience beds'),
  ('CAVE', 14, 'llm',    'claude-sonnet-5-5', 47.50, 'Script drafts'),
  ('LHK',  3,  'llm',    'claude-sonnet-5-5', 18.00, 'Script drafts'),
  ('LHK',  4,  'music',  'stub-music-v1',  20.00, 'Theme sketch')
) AS j(pkey, n, cap, model, cost, note)
JOIN projects p ON p.key = j.pkey
JOIN threads t ON t.project_id = p.id AND t.number = j.n;

INSERT INTO timelines (project_id, language, fps)
SELECT id, source_language, 24 FROM projects;
