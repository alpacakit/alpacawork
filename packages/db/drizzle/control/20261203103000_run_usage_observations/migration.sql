CREATE TABLE run_usage_observations (
  run_no INTEGER PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
  evidence TEXT NOT NULL CHECK(json_valid(evidence))
) STRICT;
