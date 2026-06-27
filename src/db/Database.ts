import { Database as SqliteDatabase } from "bun:sqlite";

export interface Lead {
  id?: number;
  url: string;
  name?: string;
  email?: string;
  phone?: string;
  source?: string;
  category?: string;
  createdAt?: string;
}

export interface Conversation {
  id?: number;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp?: string;
}

export interface AuditResult {
  id?: number;
  leadId: number;
  seoScore?: number;
  findings?: string;
  timestamp?: string;
}

export class Database {
  private db?: SqliteDatabase;

  constructor(dbPath: string = "./jarvis.db") {
    this.db = new SqliteDatabase(dbPath);
  }

  async initialize(): Promise<void> {
    if (!this.db) return;

    console.log("[Database] Initializing schema...");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL,
        name TEXT,
        email TEXT,
        phone TEXT,
        source TEXT,
        category TEXT,
        createdAt TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        timestamp TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS audits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        leadId INTEGER NOT NULL,
        seoScore INTEGER,
        findings TEXT,
        timestamp TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (leadId) REFERENCES leads(id)
      );

      CREATE TABLE IF NOT EXISTS context (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        value TEXT NOT NULL,
        updatedAt TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);

    console.log("[Database] Schema initialized.");
  }

  async saveLead(lead: Lead): Promise<number> {
    if (!this.db) throw new Error("Database not initialized");

    const result = this.db.query(`
      INSERT INTO leads (url, name, email, phone, source, category)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      lead.url,
      lead.name || null,
      lead.email || null,
      lead.phone || null,
      lead.source || null,
      lead.category || null
    );

    return result.lastInsertRowid as number;
  }

  async saveLeads(leads: Lead[]): Promise<void> {
    if (!this.db) throw new Error("Database not initialized");

    const insert = this.db.query(`
      INSERT INTO leads (url, name, email, phone, source, category)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    this.db.transaction(() => {
      for (const lead of leads) {
        insert.run(
          lead.url,
          lead.name || null,
          lead.email || null,
          lead.phone || null,
          lead.source || null,
          lead.category || null
        );
      }
    })();
  }

  async getLeads(category?: string): Promise<Lead[]> {
    if (!this.db) throw new Error("Database not initialized");

    if (category) {
      return this.db.query("SELECT * FROM leads WHERE category = ?").all(category) as Lead[];
    }
    return this.db.query("SELECT * FROM leads").all() as Lead[];
  }

  async saveConversation(conversation: Conversation): Promise<number> {
    if (!this.db) throw new Error("Database not initialized");

    const result = this.db.query(`
      INSERT INTO conversations (role, content) VALUES (?, ?)
    `).run(conversation.role, conversation.content);

    return result.lastInsertRowid as number;
  }

  async getConversations(limit: number = 50): Promise<Conversation[]> {
    if (!this.db) throw new Error("Database not initialized");

    return this.db.query(
      "SELECT * FROM conversations ORDER BY timestamp DESC LIMIT ?"
    ).all(limit) as Conversation[];
  }

  async saveAudit(audit: AuditResult): Promise<number> {
    if (!this.db) throw new Error("Database not initialized");

    const result = this.db.query(`
      INSERT INTO audits (leadId, seoScore, findings) VALUES (?, ?, ?)
    `).run(audit.leadId, audit.seoScore || null, audit.findings || null);

    return result.lastInsertRowid as number;
  }

  async setContext(key: string, value: string): Promise<void> {
    if (!this.db) throw new Error("Database not initialized");

    this.db.query(`
      INSERT INTO context (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = CURRENT_TIMESTAMP
    `).run(key, value);
  }

  async getContext(key: string): Promise<string | null> {
    if (!this.db) throw new Error("Database not initialized");

    const result = this.db.query(
      "SELECT value FROM context WHERE key = ?"
    ).get(key) as { value: string } | null;

    return result?.value || null;
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      console.log("[Database] Connection closed.");
    }
  }
}