-- Save each reviewed cut once, on the first note. Scrubbing and polling are read-only.
CREATE TABLE film_review_cuts (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cut_key text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, cut_key)
);
CREATE TABLE film_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  cut_key text NOT NULL,
  frame integer NOT NULL CHECK (frame >= 0),
  fps integer NOT NULL CHECK (fps IN (24,25,30,60)),
  scene_number integer NOT NULL,
  shot_id uuid,
  shot_number text,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  thread_id uuid UNIQUE REFERENCES threads(id) ON DELETE SET NULL,
  FOREIGN KEY (project_id, cut_key) REFERENCES film_review_cuts(project_id, cut_key) ON DELETE CASCADE
);
CREATE INDEX film_notes_by_project ON film_notes(project_id, created_at DESC);
