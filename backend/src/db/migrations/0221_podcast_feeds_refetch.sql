-- ALL-EPISODES-01: podcast feeds were stored with only their newest 200 episodes. A feed that has not changed answers a conditional request with
-- "not modified", so its older episodes would never be read. Forget the stored validators once, so each podcast feed is fetched in full at its next check.
UPDATE `feeds` SET `etag` = NULL, `last_modified` = NULL, `next_poll_at` = '1970-01-01T00:00:00.000Z' WHERE `purpose` = 'podcast';
