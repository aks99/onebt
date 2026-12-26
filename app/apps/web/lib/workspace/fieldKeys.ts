// The key of the idea sentence in field_versions. A talk holds several candidate ideas, so the sentence has one box, and
// one list of versions, per idea. The same pattern is in the database (field_versions_field_key_check, migration 0041).
// Pure, so a screen can build the key without the server code of fields.ts.
const IDEA_KEY = /^idea\.throughline\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const ideaFieldKey = (ideaId: string) => `idea.throughline.${ideaId.toLowerCase()}`;
/** The idea an idea-sentence key belongs to, or null when it is any other key. */
export const ideaIdOf = (key: unknown): string | null => (typeof key === "string" ? IDEA_KEY.exec(key)?.[1] ?? null : null);
