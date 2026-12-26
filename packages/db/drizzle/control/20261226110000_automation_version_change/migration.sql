-- What an alpacawork update changed in a built-in automation, in one line, kept with the version the update saved.
-- NULL for every version a person or an AI saved, and for the first one installed.
ALTER TABLE automation_versions ADD COLUMN change TEXT;
