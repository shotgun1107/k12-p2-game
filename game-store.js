"use strict";

const { DatabaseSync } = require("node:sqlite");

const BOARD_SIZE = 9;
const CELL_COUNT = BOARD_SIZE ** 2;

function openGame(filename) {
  const db = new DatabaseSync(filename);

  try {
    db.exec(`
      PRAGMA busy_timeout = 1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS game_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        round INTEGER NOT NULL CHECK (round BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cells (
        position INTEGER PRIMARY KEY CHECK (position BETWEEN 0 AND ${CELL_COUNT - 1}),
        team TEXT NOT NULL CHECK (team IN ('blue', 'coral'))
      ) STRICT;
      INSERT INTO game_state (id, round) VALUES (1, 1) ON CONFLICT(id) DO NOTHING;
      COMMIT;
    `);

    const hasTitleColumn = db.prepare("PRAGMA table_info(game_state)").all()
      .some(({ name }) => name === "title");
    const titleExpression = hasTitleColumn ? "game_state.title" : "'칸 따기'";
    const read = db.prepare(`
      SELECT game_state.round, ${titleExpression} AS title, cells.position, cells.team
      FROM game_state LEFT JOIN cells ON TRUE
      WHERE game_state.id = 1
      ORDER BY cells.position
    `);
    const claim = db.prepare(`
      INSERT INTO cells (position, team)
      SELECT ?, ? FROM game_state WHERE id = 1 AND round = ?
      ON CONFLICT(position) DO NOTHING
    `);
    const advance = db.prepare(`
      UPDATE game_state SET round = round + 1
      WHERE id = 1 AND round = ? AND (SELECT count(*) FROM cells) = ${CELL_COUNT}
    `);

    return {
      snapshot() {
        const records = read.all();
        const cells = Array(CELL_COUNT).fill(null);
        const scores = { blue: 0, coral: 0 };
        for (const { position, team } of records) {
          if (position !== null) {
            cells[position] = team;
            scores[team]++;
          }
        }

        const finished = scores.blue + scores.coral === CELL_COUNT;
        const winner = finished ? (scores.blue > scores.coral ? "blue" : "coral") : null;
        const { round, title } = records[0];
        return { type: "state", round, title, size: BOARD_SIZE, cells, scores, winner };
      },

      place(round, position, team) {
        return claim.run(position, team, round).changes > 0;
      },

      nextRound(round) {
        db.exec("BEGIN IMMEDIATE");
        try {
          const changed = advance.run(round).changes > 0;
          if (changed) db.exec("DELETE FROM cells");
          db.exec("COMMIT");
          return changed;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },

      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { CELL_COUNT, openGame };
