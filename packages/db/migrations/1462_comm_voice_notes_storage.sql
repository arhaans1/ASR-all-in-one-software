-- Communication Hub Phase C (docs/COMM-HUB.md "Voice notes"): voice notes recorded in a client's chat are kept like
-- the chat's documents, in the private "library" bucket at <sub>/chat/<uuid>.<ext>, and saved to the Library's
-- "Chat Uploads". The bucket also takes the audio types now (added to its list; nothing is removed).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping voice note storage';
    RETURN;
  END IF;
  UPDATE storage.buckets
  SET allowed_mime_types = (
    SELECT array_agg(DISTINCT m ORDER BY m)
    FROM unnest(allowed_mime_types || ARRAY['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg']) AS m)
  WHERE id = 'library' AND allowed_mime_types IS NOT NULL;
END $$;
