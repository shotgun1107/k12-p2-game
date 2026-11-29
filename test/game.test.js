"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { on, once } = require("node:events");
const { mkdtempSync, rmSync, statSync } = require("node:fs");
const { request } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");

async function start(t, db, version) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: join(__dirname, ".."),
    env: { ...process.env, PORT: "0", DB_PATH: db, K12_COMMIT: version },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  const exit = once(child, "exit");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    return exit;
  };
  t.after(stop);

  const output = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(output, "line", { signal: AbortSignal.timeout(5000) }),
    exit.then(([code, signal]) => {
      throw new Error(`Server exited before listening (${code ?? signal})\n${stderr}`);
    }),
  ]);
  const listening = /^Listening on port (\d+)$/.exec(line);
  assert.ok(listening, line);
  return { port: Number(listening[1]), stop };
}

async function nextState(socket, matches = () => true) {
  const signal = AbortSignal.timeout(5000);
  for await (const [{ data }] of on(socket, "message", { signal })) {
    const update = JSON.parse(data);
    if (matches(update)) return update;
  }
}

function connect(t, port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
  t.after(() => socket.close());
  return socket;
}

function send(socket, action) {
  socket.send(JSON.stringify(action));
}

function place(socket, position, team, round = 1) {
  send(socket, { type: "place", round, position, team });
}

function get(port, path) {
  return fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
}

test("HTTP and WebSocket clients share a round across a process and commit change", { timeout: 25_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "p2-game-server-"));
  const db = join(directory, "db.sqlite");
  try {
    const commit = "1234567890abcdef1234567890abcdef12345678";
    const first = await start(t, db, commit);

    const health = await get(first.port, "/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const version = await get(first.port, "/version");
    assert.equal(version.status, 200);
    assert.deepEqual(await version.json(), { version: commit });
    const html = await get(first.port, "/");
    assert.equal(html.status, 200);
    assert.match(await html.text(), /<title>칸 따기<\/title>/);
    const script = await get(first.port, "/game.js");
    assert.equal(script.status, 200);
    assert.match(await script.text(), /new WebSocket/);
    const css = await get(first.port, "/style.css");
    assert.equal(css.status, 200);
    assert.match(await css.text(), /\.board/);
    assert.equal(statSync(db).mode & 0o777, 0o640);

    const left = connect(t, first.port);
    const right = connect(t, first.port);
    const initial = await Promise.all([nextState(left), nextState(right)]);
    assert.deepEqual(initial[0], initial[1]);
    assert.equal(initial[0].size, 9);
    assert.deepEqual(initial[0].scores, { blue: 0, coral: 0 });

    const claimed = Promise.all([nextState(left), nextState(right)]);
    place(left, 0, "blue");
    const [leftState, rightState] = await claimed;
    assert.deepEqual(leftState, rightState);
    assert.equal(rightState.cells[0], "blue");

    const updates = Promise.all([nextState(left), nextState(right)]);
    send(right, { type: "next-round", round: 1 });
    place(right, 0, "coral");
    place(right, 1, "coral");
    const [saved, mirrored] = await updates;
    assert.deepEqual(saved, mirrored);
    assert.deepEqual(saved.cells.slice(0, 2), ["blue", "coral"]);
    assert.deepEqual(saved.scores, { blue: 1, coral: 1 });

    const fragmentedUpdate = nextState(left);
    const fragmentSocket = await upgradeFromPublicOrigin(t, first.port);
    const message = Buffer.from(JSON.stringify({ type: "place", round: 1, position: 2, team: "blue" }));
    fragmentSocket.write(clientFrame(0x01, message.subarray(0, 18)));
    fragmentSocket.write(clientFrame(0x80, message.subarray(18)));
    const fragmented = await fragmentedUpdate;
    assert.equal(fragmented.cells[2], "blue");
    fragmentSocket.destroy();

    assert.deepEqual(await first.stop(), [0, null]);
    const secondCommit = "fedcba0987654321fedcba0987654321fedcba098";
    const second = await start(t, db, secondCommit);
    const updatedVersion = await get(second.port, "/version");
    assert.equal(updatedVersion.status, 200);
    assert.deepEqual(await updatedVersion.json(), { version: secondCommit });

    const restored = connect(t, second.port);
    assert.deepEqual(await nextState(restored), fragmented);

    const finished = nextState(restored, (state) => Boolean(state.winner));
    for (let position = 3; position < fragmented.cells.length; position++) {
      place(restored, position, "blue");
    }
    const result = await finished;
    assert.equal(result.winner, "blue");
    assert.deepEqual(result.scores, { blue: 80, coral: 1 });

    const newRound = nextState(restored);
    send(restored, { type: "next-round", round: 1 });
    const cleared = await newRound;
    assert.equal(cleared.round, 2);
    assert.deepEqual(cleared.cells, Array(81).fill(null));
    assert.deepEqual(cleared.scores, { blue: 0, coral: 0 });

    const firstClaim = nextState(restored);
    place(restored, 0, "coral", 1);
    place(restored, 0, "blue", 2);
    assert.equal((await firstClaim).cells[0], "blue");
    assert.deepEqual(await second.stop(), [0, null]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function upgradeFromPublicOrigin(t, port) {
  const req = request({
    hostname: "127.0.0.1",
    port,
    path: "/play",
    headers: {
      Host: "p2-game.kimimrom.com",
      Origin: "https://p2-game.kimimrom.com",
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    },
  });
  t.after(() => req.destroy());
  const upgraded = once(req, "upgrade", { signal: AbortSignal.timeout(5000) });
  req.end();
  const [response, socket] = await upgraded;
  t.after(() => socket.destroy());
  assert.equal(response.statusCode, 101);
  assert.equal(response.headers["sec-websocket-accept"], "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  socket.resume();
  return socket;
}

function clientFrame(flags, payload) {
  const mask = Buffer.from([15, 37, 57, 91]);
  const header = Buffer.from([flags, 0x80 | payload.length]);
  const masked = payload.map((byte, index) => byte ^ mask[index % mask.length]);
  return Buffer.concat([header, mask, masked]);
}
