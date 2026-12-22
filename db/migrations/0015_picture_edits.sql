-- A local cut moves picture independently of the speech, cues and music.
-- Point directly at the original sound timing, so repeated moves need only one join.
-- A NULL sound revision on a picture-only edit preserves the automatic sound clock.
ALTER TABLE film_timing_revisions
  ADD COLUMN picture_only boolean NOT NULL DEFAULT false,
  ADD COLUMN sound_revision_id uuid REFERENCES film_timing_revisions(id),
  ADD CONSTRAINT picture_edit_has_frames CHECK (NOT picture_only OR fps IS NOT NULL),
  ADD CONSTRAINT sound_anchor_for_picture_only CHECK (picture_only OR sound_revision_id IS NULL);
