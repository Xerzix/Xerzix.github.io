-- My List for titles of the full catalogue (discovery: 050–059). They are not rows of `titles`,
-- so they are kept apart, with a small copy of their details to draw the card from. The copy is
-- refreshed monthly and never kept past six months (js/core/catalog-title.js).
CREATE TABLE IF NOT EXISTS catalog_watchlist (
  profile_id   TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  title_id     TEXT NOT NULL,              -- catalog-movie-603, catalog-tv-1399
  item         TEXT NOT NULL,              -- JSON, savedItem()
  min_age      INTEGER NOT NULL,           -- 18 when the title has no known rating
  added_at     TEXT NOT NULL,
  refreshed_at TEXT NOT NULL,
  sort_order   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, title_id)
);
