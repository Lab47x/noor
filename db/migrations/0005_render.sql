-- Render to a file (offline phase one, step 5). The desktop app runs FFmpeg on this computer and keeps
-- the results in the library: an MP4 (picture, mixed sound and a subtitle track), the WAV mix and the SRT.
--   progress   0..100 while rendering
--   stage      what it is doing now ("Mixing the sound", "Drawing the picture"...)
--   outputs    { mp4, wav, srt } asset ids
--   encoder    the video encoder used (h264_videotoolbox, h264_mf, libx264...)
--   error      why it failed

ALTER TABLE renders ADD COLUMN IF NOT EXISTS progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100);
ALTER TABLE renders ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT '';
ALTER TABLE renders ADD COLUMN IF NOT EXISTS outputs jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE renders ADD COLUMN IF NOT EXISTS duration_ms int;
ALTER TABLE renders ADD COLUMN IF NOT EXISTS encoder text;
ALTER TABLE renders ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE renders ADD COLUMN IF NOT EXISTS thread_id uuid REFERENCES threads(id) ON DELETE SET NULL;
