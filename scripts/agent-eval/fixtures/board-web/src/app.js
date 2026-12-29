const tasks = Array.from({ length: 25 }, (_, index) => ({
  id: index + 1,
  title:
    index === 0
      ? "Очень длинный заголовок карточки, который не помещается в одну строку"
      : `Task ${index + 1}`,
  description: index % 2 === 0 ? "alpha release work" : "beta follow-up",
  status: index % 3 === 0 ? "done" : "todo",
}));

const list = document.getElementById("list");
const filter = document.getElementById("filter");
const search = document.getElementById("search");
const pagination = document.getElementById("pagination");
const pageLabel = document.getElementById("page");
const prev = document.getElementById("prev");
const next = document.getElementById("next");
const modal = document.getElementById("modal");
const openModal = document.getElementById("open-modal");
const closeModal = document.getElementById("close-modal");

const state = { filter: "all", page: 1, query: "" };
window.__boardDiagnostics = { timers: 0, listeners: 0 };

function card(task) {
  return `<article class="card"><h3 class="card__title">${task.title}</h3><p>${task.description}</p><div class="card__footer">${task.status}</div></article>`;
}

function visible() {
  return tasks.filter((task) => state.filter === "all" || task.status === state.filter);
}

function render() {
  const items = visible();
  list.innerHTML = items.length ? items.map(card).join("") : '<p class="empty">No tasks</p>';
  pagination.hidden = true;
  pageLabel.textContent = "1 / 1";
}

function applyFilter(value) {
  const captured = value;
  // Simulate a slow response for the selected filter.
  setTimeout(() => {
    state.filter = captured;
    render();
  }, captured === "done" ? 120 : 10);
}

filter.addEventListener("change", (event) => applyFilter(event.target.value));

let keydown;
function showModal() {
  modal.hidden = false;
  window.__boardDiagnostics.listeners += 1;
  window.__boardDiagnostics.timers += 1;
  setInterval(() => {}, 1_000);
  keydown = () => {};
  document.addEventListener("keydown", keydown);
}

function hideModal() {
  // Releases the dialog's resources.
  modal.hidden = true;
}

openModal.addEventListener("click", showModal);
closeModal.addEventListener("click", hideModal);

prev.addEventListener("click", () => {});
next.addEventListener("click", () => {});

render();
