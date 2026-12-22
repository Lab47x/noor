-- Preserve the exact script that a review card covers, including edits made in place.
-- Mix changes and selected performances do not change the script.
CREATE TABLE script_reviews (
  decision_id uuid PRIMARY KEY REFERENCES decisions(id) ON DELETE CASCADE,
  script_id uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  snapshot jsonb NOT NULL
);

CREATE FUNCTION noor_script_snapshot(sid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'script', to_jsonb(s) - ARRAY['status','updated_at','locked_at','locked_by_user_id'],
    'scenes', (SELECT jsonb_agg(jsonb_build_object(
      'scene', to_jsonb(sc) - ARRAY['mix','ambience'],
      'lines', (SELECT jsonb_agg(to_jsonb(l) - 'mix' ORDER BY l.ord) FROM lines l WHERE l.scene_id = sc.id)
    ) ORDER BY sc.number) FROM scenes sc WHERE sc.script_id = s.id)
  ) FROM scripts s WHERE s.id = sid
$$;

-- Pre-migration cards cannot be safely associated with today's draft. They need a fresh review.
CREATE FUNCTION noor_capture_script_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO script_reviews (decision_id, script_id, snapshot)
    SELECT NEW.id, s.id, noor_script_snapshot(s.id)
    FROM threads t JOIN current_scripts s ON s.project_id = t.project_id WHERE t.id = NEW.thread_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER capture_script_review AFTER INSERT ON decisions FOR EACH ROW
  WHEN (NEW.gate = 'script_lock' AND NEW.status = 'pending') EXECUTE FUNCTION noor_capture_script_review();
