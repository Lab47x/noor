-- Physical scene, line and shot IDs stay version-specific. The first occurrence
-- of a logical entity uses its own UUID, so old scripts need no backfill and
-- existing script-review snapshots are unchanged.
CREATE TABLE script_continuity (
  script_id uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  scene_id uuid UNIQUE REFERENCES scenes(id) ON DELETE CASCADE,
  line_id uuid UNIQUE REFERENCES lines(id) ON DELETE CASCADE,
  shot_id uuid UNIQUE REFERENCES shots(id) ON DELETE CASCADE,
  logical_id uuid NOT NULL,
  previous_id uuid,
  state text NOT NULL CHECK (state IN ('matched', 'ambiguous')),
  PRIMARY KEY (script_id, logical_id),
  CHECK (num_nonnulls(scene_id, line_id, shot_id) = 1),
  CHECK ((state = 'matched') = (previous_id IS NOT NULL))
);

-- A revision can select/reject a reused asset independently. Both rows point
-- at one immutable storage key. Protect the original while a revision uses it.
ALTER TABLE assets ADD COLUMN reused_from_asset_id uuid REFERENCES assets(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX assets_reused_idx ON assets (reused_from_asset_id) WHERE reused_from_asset_id IS NOT NULL;

-- An edit in place can leave older candidates available to the creator. Do
-- not silently carry them into a later import as if they came from that edit.
-- Only media already attached at edit time is affected. A later take is fresh.
ALTER TABLE assets ADD COLUMN owner_changed boolean NOT NULL DEFAULT false;
CREATE FUNCTION noor_mark_edited_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'lines' THEN
    UPDATE assets SET owner_changed = true
      WHERE line_id = NEW.id OR shot_id IN (
        SELECT id FROM shots WHERE scene_id = NEW.scene_id AND NEW.id = ANY(line_ids)
      );
  ELSIF TG_TABLE_NAME = 'shots' THEN
    UPDATE assets SET owner_changed = true WHERE shot_id = NEW.id;
  ELSE
    UPDATE assets SET owner_changed = true WHERE scene_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER edited_line_media AFTER UPDATE ON lines FOR EACH ROW
  WHEN ((OLD.kind, OLD.text, OLD.direction, OLD.speaker_label, OLD.speaker_character_id, OLD.source_ref)
    IS DISTINCT FROM (NEW.kind, NEW.text, NEW.direction, NEW.speaker_label, NEW.speaker_character_id, NEW.source_ref))
  EXECUTE FUNCTION noor_mark_edited_media();
CREATE TRIGGER edited_shot_media AFTER UPDATE ON shots FOR EACH ROW
  WHEN ((OLD.description, OLD.prompt, OLD.camera, OLD.line_ids, OLD.character_ids, OLD.location_id, OLD.props, OLD.motion, OLD.continuity)
    IS DISTINCT FROM (NEW.description, NEW.prompt, NEW.camera, NEW.line_ids, NEW.character_ids, NEW.location_id, NEW.props, NEW.motion, NEW.continuity))
  EXECUTE FUNCTION noor_mark_edited_media();
CREATE TRIGGER edited_bed_media AFTER UPDATE ON scenes FOR EACH ROW
  WHEN ((OLD.title, OLD.slug, OLD.time_of_day, OLD.ambience, OLD.summary)
    IS DISTINCT FROM (NEW.title, NEW.slug, NEW.time_of_day, NEW.ambience, NEW.summary))
  EXECUTE FUNCTION noor_mark_edited_media();
