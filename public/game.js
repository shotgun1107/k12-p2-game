"use strict";

const teamNames = { blue: "파랑 팀", coral: "산호 팀" };
const teams = [...document.querySelectorAll(".team")];
const board = document.getElementById("board");
const gameTitle = document.getElementById("game-title");
const defaultTitle = gameTitle.textContent;
const connection = document.getElementById("connection");
const roundLabel = document.getElementById("round-label");
const remainingLabel = document.getElementById("remaining");
const roundStatus = document.getElementById("round-status");
const nextRound = document.getElementById("next-round");
const scores = {
  blue: document.getElementById("blue-score"),
  coral: document.getElementById("coral-score"),
};
const shares = {
  blue: document.getElementById("blue-share"),
  coral: document.getElementById("coral-share"),
};

let team = null;
let state = null;
let socket;
let synchronized = false;
let retryDelay = 500;
let buttons = [];
let activeCell = 0;

function send(action) {
  if (synchronized && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ ...action, round: state.round }));
  }
}

function createBoard(size) {
  board.style.setProperty("--board-size", size);
  activeCell = 0;
  buttons = Array.from({ length: size ** 2 }, (_, position) => {
    const cell = document.createElement("button");
    cell.className = "cell";
    cell.type = "button";
    cell.dataset.position = position;
    cell.tabIndex = position === 0 ? 0 : -1;
    cell.addEventListener("click", () => {
      if (cell.getAttribute("aria-disabled") === "false") {
        send({ type: "place", position, team });
      }
    });
    return cell;
  });
  board.replaceChildren(...buttons);
}

function updateBoard() {
  if (!state) return;
  if (buttons.length !== state.cells.length) createBoard(state.size);

  for (const button of buttons) {
    const position = Number(button.dataset.position);
    const owner = state.cells[position];
    const row = Math.floor(position / state.size) + 1;
    const column = (position % state.size) + 1;
    button.setAttribute("aria-label", `${row}행 ${column}열, ${teamNames[owner] ?? "빈 칸"}`);
    button.setAttribute("aria-disabled", String(!synchronized || !team || Boolean(owner)));
    if (owner) {
      button.dataset.team = owner;
    } else {
      delete button.dataset.team;
    }
  }
}

function render() {
  updateBoard();
  if (!state) return;

  const title = state.title ?? defaultTitle;
  if (gameTitle.textContent !== title) {
    gameTitle.textContent = title;
    document.title = title;
  }

  const total = state.cells.length;
  roundLabel.textContent = `${state.round}라운드`;
  const remainingCells = total - state.scores.blue - state.scores.coral;
  remainingLabel.textContent = remainingCells > 0 ? `남은 칸 ${remainingCells}개` : "판 가득 참";
  for (const name of Object.keys(teamNames)) {
    scores[name].textContent = state.scores[name];
    shares[name].style.width = `${100 * state.scores[name] / total}%`;
  }

  let status = team ? `${teamNames[team]}으로 참가 중` : "참가할 팀을 고르세요.";
  if (state.winner) status = `${teamNames[state.winner]} 승리!`;
  if (roundStatus.textContent !== status) roundStatus.textContent = status;
  if (state.winner) {
    roundStatus.dataset.winner = "";
    roundStatus.dataset.team = state.winner;
  } else {
    delete roundStatus.dataset.winner;
    delete roundStatus.dataset.team;
  }
  nextRound.hidden = !state.winner;
  nextRound.disabled = !synchronized;
}

for (const button of teams) {
  button.addEventListener("click", () => {
    team = button.dataset.team;
    board.dataset.team = team;
    for (const choice of teams) {
      choice.setAttribute("aria-pressed", String(choice === button));
    }
    render();
  });
}

board.addEventListener("focusin", (event) => {
  const position = Number(event.target.dataset.position);
  if (!Number.isInteger(position)) return;
  buttons[activeCell].tabIndex = -1;
  buttons[position].tabIndex = 0;
  activeCell = position;
});

board.addEventListener("keydown", (event) => {
  const size = state.size;
  const position = activeCell;
  const column = position % size;
  let destination = position;

  switch (event.key) {
    case "ArrowLeft":
      if (column > 0) destination--;
      break;
    case "ArrowRight":
      if (column < size - 1) destination++;
      break;
    case "ArrowUp":
      if (position >= size) destination -= size;
      break;
    case "ArrowDown":
      if (position + size < buttons.length) destination += size;
      break;
    default:
      return;
  }
  event.preventDefault();
  buttons[destination].focus();
});

nextRound.addEventListener("click", () => send({ type: "next-round" }));

function connect() {
  const address = new URL("/play", location.href);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(address);

  socket.addEventListener("message", (event) => {
    const update = JSON.parse(event.data);
    if (update.type !== "state") return;
    state = update;
    if (!synchronized) {
      synchronized = true;
      retryDelay = 500;
      connection.dataset.online = "true";
      connection.textContent = "실시간 연결";
    }
    render();
  });

  socket.addEventListener("close", () => {
    synchronized = false;
    connection.dataset.online = "false";
    connection.textContent = "재연결 중";
    render();

    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 8000);
  });
}

connect();
