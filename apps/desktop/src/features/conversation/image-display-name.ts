/** A short, human title for an attached image; UUID screen clips become "Screenshot". */
export function imageDisplayName(name: string): string {
  const base = name.split(/[\\/]/).pop()?.trim() || "Image";
  const uuid =
    /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?(?:\.[a-z0-9]+)?$/i;
  if (uuid.test(base)) return "Screenshot";
  if (/^screen-\d+\.png$/i.test(base)) return "Screen capture";
  if (/^pasted-image\.png$/i.test(base)) return "Pasted image";
  const withoutExtension = base.replace(/\.[^.]+$/, "").trim();
  if (!withoutExtension) return "Image";
  return withoutExtension.length > 48 ? `${withoutExtension.slice(0, 45)}…` : withoutExtension;
}
