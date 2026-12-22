ALTER TABLE `conversations` ADD `coding_session_id` text REFERENCES coding_sessions(id) ON DELETE set null;
