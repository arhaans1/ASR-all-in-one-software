-- Private lesson videos (docs/COURSES.md "Private lesson videos"): a lesson's Library video is served to members as a
-- signed link to a private copy, kept in the private "library" bucket at <sub>/course-videos/<path> (made by the
-- server, packages/core/src/lesson-videos.ts). The bucket also takes the Library's video types now (added to its list;
-- nothing is removed). No storage policy changes: the team's existing library rules cover their own account's folder.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping lesson video storage';
    RETURN;
  END IF;
  UPDATE storage.buckets
  SET allowed_mime_types = (
    SELECT array_agg(DISTINCT m ORDER BY m)
    FROM unnest(allowed_mime_types || ARRAY['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v']) AS m)
  WHERE id = 'library' AND allowed_mime_types IS NOT NULL;
END $$;
