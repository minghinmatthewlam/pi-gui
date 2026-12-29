const items = [
  { id: "1", title: "Виджет", price: 19.9, quantity: 0 },
  { id: "2", title: "Гаджет", price: 5.0, quantity: 0 },
  { id: "3", title: "Кабель", price: 2.5, quantity: 0 },
];

const catalog = document.getElementById("catalog");
const lines = document.getElementById("lines");
const total = document.getElementById("total");
const reset = document.getElementById("reset");

const money = (value) => value.toFixed(2);

function render() {
  catalog.innerHTML = items
    .map(
      (item) =>
        `<li data-catalog="${item.id}"><span>${item.title}</span> <span>${money(item.price)} ₽</span> ` +
        `<button type="button" data-add="${item.id}">+</button></li>`,
    )
    .join("");
  const chosen = items.filter((item) => item.quantity > 0);
  lines.innerHTML = chosen.length
    ? chosen
        .map(
          (item) =>
            `<li data-line="${item.id}"><span>${item.title}</span> <span data-qty="${item.id}">${item.quantity}</span> шт. ` +
            `<button type="button" data-remove="${item.id}">−</button></li>`,
        )
        .join("")
    : '<li class="shop__empty">Корзина пуста</li>';
  total.textContent = money(chosen.reduce((sum, item) => sum + item.price, 0));
}

function add(id) {
  const item = items.find((entry) => entry.id === id);
  if (!item) return;
  item.quantity += 1;
  render();
}

function remove(id) {
  const item = items.find((entry) => entry.id === id);
  if (!item || item.quantity === 0) return;
  item.quantity -= 1;
  render();
}

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const added = target.dataset.add;
  const removed = target.dataset.remove;
  if (added) add(added);
  if (removed) remove(removed);
});

reset.addEventListener("click", () => {
  for (const item of items) item.quantity = 0;
  render();
});

render();
