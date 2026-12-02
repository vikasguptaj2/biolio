type DraftRow = { clientKey?: string; id?: string; slug?: string; title?: string };
type SavedRow = { id: string; position?: number; slug?: string };
const collections = ["links", "gallery", "collaborations", "blogPosts"] as const;
type Sent = Partial<Record<typeof collections[number], DraftRow[]>>;

export function prepareDraftChanges(previous: string, current: string, ids: Map<string, string>) {
  const before = JSON.parse(previous);
  const next = JSON.parse(current);
  const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(before[key])));
  const sent: Sent = {};
  for (const name of collections) {
    const rows = changed[name];
    if (!Array.isArray(rows)) continue;
    sent[name] = rows;
    changed[name] = rows.map(({ clientKey, ...row }) => ({
      ...row, id: row.id || ids.get(clientKey) || undefined,
    }));
  }
  return { changed, sent };
}

export function rememberDraftIds(sent: Sent, saved: Partial<Record<keyof Sent, SavedRow[]>>, ids: Map<string, string>) {
  for (const name of collections) {
    const rows = sent[name];
    if (!rows) continue;
    // The server returns the normalized article slug, even while a creator
    // is still typing it. Keep the same article ID across subsequent edits.
    const bySlug = name === "blogPosts" ? new Map(rows.map((row, index) => {
      const title = row.title?.trim().slice(0,180) || "Untitled Story";
      const slug = (row.slug || title).trim().slice(0,80).toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "story-" + (index + 1);
      return [slug, row];
    })) : null;
    for (const entry of saved[name] || []) {
      const row = bySlug ? bySlug.get(entry.slug || "") : rows[entry.position ?? -1];
      if (row?.clientKey) ids.set(row.clientKey, entry.id);
    }
  }
}
