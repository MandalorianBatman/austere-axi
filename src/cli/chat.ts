// The table the hub's own messages to the Mothership were kept in, before the Mothership view went (chats.ts
// replaced it). Nothing writes it now; the table stays so a hub.db made by an older release keeps its shape.
export const CHAT_SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_sent (
  id TEXT PRIMARY KEY,
  home TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_sent_home ON chat_sent(home, at);
`;
