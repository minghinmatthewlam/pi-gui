function escape(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows) {
  const lines = ["id,name,amount"];
  for (const row of rows) lines.push([row.id, row.name, row.amount].map(escape).join(","));
  return `${lines.join("\n")}\n`;
}
