-- MEDIA-SCALE-01: one full-text index over every kind of media (episodes, songs, videos, books), the same external-content pattern as
-- 0028 and 0063 (the index keeps only postings, never a second copy of the text). Words match from their start as typed (`prefix`), accents
-- and case do not matter, and bm25 ranks a title hit above a notes hit. Reading is gated by the caller's own item query; this table only
-- answers "which rows contain these words".
CREATE VIRTUAL TABLE `media_items_fts` USING fts5(title, subtitle, artist, album, description, content='media_items', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2', prefix='2 3 4');--> statement-breakpoint
CREATE TRIGGER `media_items_fts_ai` AFTER INSERT ON `media_items` BEGIN
  INSERT INTO `media_items_fts` (rowid, title, subtitle, artist, album, description) VALUES (new.rowid, new.title, new.subtitle, new.artist, new.album, new.description);
END;--> statement-breakpoint
CREATE TRIGGER `media_items_fts_ad` AFTER DELETE ON `media_items` BEGIN
  INSERT INTO `media_items_fts` (`media_items_fts`, rowid, title, subtitle, artist, album, description) VALUES ('delete', old.rowid, old.title, old.subtitle, old.artist, old.album, old.description);
END;--> statement-breakpoint
-- Only a change to the indexed words re-indexes: a play count or a scan stamp never touches the index.
CREATE TRIGGER `media_items_fts_au` AFTER UPDATE OF title, subtitle, artist, album, description ON `media_items` BEGIN
  INSERT INTO `media_items_fts` (`media_items_fts`, rowid, title, subtitle, artist, album, description) VALUES ('delete', old.rowid, old.title, old.subtitle, old.artist, old.album, old.description);
  INSERT INTO `media_items_fts` (rowid, title, subtitle, artist, album, description) VALUES (new.rowid, new.title, new.subtitle, new.artist, new.album, new.description);
END;--> statement-breakpoint
INSERT INTO `media_items_fts` (`media_items_fts`) VALUES ('rebuild');
