"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { CELL_COUNT, openGame } = require("../game-store");

test("SQLite initializes the registered tables and preserves an existing game", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "p2-game-database-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "db.sqlite");

  const initial = openGame(path);
  let saved;
  try {
    assert.equal(initial.snapshot().round, 1);
    assert.deepEqual(initial.snapshot().cells, Array(CELL_COUNT).fill(null));
    assert.equal(initial.nextRound(1), false);
    assert.equal(initial.place(1, 0, "blue"), true);
    saved = initial.snapshot();
  } finally {
    initial.close();
  }

  const reopened = openGame(path);
  try {
    assert.deepEqual(reopened.snapshot(), saved);
  } finally {
    reopened.close();
  }

  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(reader.prepare("SELECT id FROM game_state WHERE round = 1").get().id, 1);
    assert.equal(reader.prepare("SELECT team FROM cells WHERE position = 0").get().team, "blue");
    assert.equal(reader.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    reader.close();
  }
});
