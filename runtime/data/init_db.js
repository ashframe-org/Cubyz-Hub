// data/init_db.js
const Database = require('better-sqlite3');
const db = new Database('./data/addons.sqlite');

db.prepare(`
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`).run();

console.log('✅ users table created');
db.close();
