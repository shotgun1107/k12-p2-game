"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { CELL_COUNT, openGame } = require("../game-store");
const migration = require("../k12/migrations/S0-S1.json");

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

test("S0-S1 preserves existing rounds and cells and reads the stored title", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "p2-game-expand-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "db.sqlite");

  const game = openGame(path);
  let baseline;
  try {
    assert.equal(game.place(1, 3, "blue"), true);
    assert.equal(game.place(1, 6, "coral"), true);
    baseline = game.snapshot();
    assert.equal(baseline.title, "칸 따기");
  } finally {
    game.close();
  }

  const writer = new DatabaseSync(path);
  const storedTitle = "주말 칸 따기";
  try {
    const readRows = writer.prepare(`
      SELECT game_state.id, game_state.round, cells.position, cells.team
      FROM game_state LEFT JOIN cells ON TRUE
      ORDER BY game_state.id, cells.position
    `);
    const readColumns = writer.prepare("PRAGMA table_info(game_state)");
    const before = readRows.all();
    assert.deepEqual(readColumns.all().map(({ name }) => name), ["id", "round"]);

    const verifyChecks = () => {
      for (const sql of migration.checks) {
        const rows = writer.prepare(sql).all();
        assert.ok(rows.length > 0, sql);
        assert.ok(rows.every((row) => Object.values(row)[0]), sql);
      }
    };
    verifyChecks();
    writer.exec("BEGIN IMMEDIATE");
    writer.exec(migration.sql);
    writer.exec("COMMIT");
    verifyChecks();

    assert.deepEqual(readColumns.all().map(({ name }) => name), ["id", "round", "title"]);
    assert.deepEqual(readRows.all(), before);
    assert.equal(writer.prepare("SELECT title FROM game_state WHERE id = 1").get().title, baseline.title);
    writer.prepare("UPDATE game_state SET title = ? WHERE id = 1").run(storedTitle);
  } finally {
    writer.close();
  }

  const migrated = openGame(path);
  try {
    assert.deepEqual(migrated.snapshot(), { ...baseline, title: storedTitle });
  } finally {
    migrated.close();
  }
});
