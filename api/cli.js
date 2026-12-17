#!/usr/bin/env node
'use strict';

// Recovery commands for ctrlTAB. Safe to run next to the API:
//   docker compose exec api node cli.js <command>
// When the stack is down:
//   docker compose run --rm api node cli.js <command>

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const { openDatabase } = require('./db');
const { BCRYPT_COST, generatePassword } = require('./passwords');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'ctrltab.db');

const USAGE = `Usage: node cli.js <command> [username]

Commands:
  list-users               List all users
  reset-password <user>    Give <user> a one-time password. They choose a new one
                           at their next sign-in, and all their devices are signed out.
  promote <user>           Give <user> admin rights
`;

function findUser(db, username) {
  if (!username) {
    console.error('Missing username.\n');
    console.error(USAGE);
    return null;
  }
  const user = db.prepare('SELECT id, username, is_admin FROM users WHERE username = ?').get(username);
  if (!user) console.error(`No user named "${username}". Run "node cli.js list-users" to see all users.`);
  return user;
}

function listUsers(db) {
  const users = db.prepare('SELECT id, username, is_admin, must_change_password, created_at FROM users ORDER BY id').all();
  if (!users.length) {
    console.log('No users yet. The API creates the admin account at its first start.');
    return 0;
  }
  const rows = [['ID', 'USERNAME', 'ADMIN', 'MUST CHANGE PASSWORD', 'CREATED']].concat(users.map(u => [
    String(u.id), u.username, u.is_admin ? 'yes' : 'no', u.must_change_password ? 'yes' : 'no', String(u.created_at),
  ]));
  const widths = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  for (const row of rows) console.log(row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd());
  return 0;
}

function resetPassword(db, username) {
  const user = findUser(db, username);
  if (!user) return 1;
  const password = generatePassword();
  const hash = bcrypt.hashSync(password, BCRYPT_COST);
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, token_version = token_version + 1 WHERE id = ?')
    .run(hash, user.id);
  // Printed here only, never written to the API logs
  console.log(`One-time password for "${user.username}": ${password}`);
  console.log('Sign in with it; ctrlTAB will ask for a new password. All existing sign-ins of this user have ended.');
  return 0;
}

function promote(db, username) {
  const user = findUser(db, username);
  if (!user) return 1;
  if (user.is_admin) {
    console.log(`"${user.username}" is already an admin.`);
    return 0;
  }
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(user.id);
  console.log(`"${user.username}" is now an admin.`);
  return 0;
}

function main(args) {
  const [command, username] = args;
  if (!command || ['help', '--help', '-h'].includes(command)) {
    process.stdout.write(USAGE);
    return command ? 0 : 1;
  }
  const commands = { 'list-users': listUsers, 'reset-password': resetPassword, promote };
  if (!commands[command]) {
    console.error(`Unknown command "${command}".\n`);
    console.error(USAGE);
    return 1;
  }
  if (!fs.existsSync(DB_PATH)) {
    console.error(`No database at ${DB_PATH}. Start the API once, or set DB_PATH.`);
    return 1;
  }

  const db = openDatabase(DB_PATH);
  try {
    return commands[command](db, username);
  } finally {
    db.close();
  }
}

process.exitCode = main(process.argv.slice(2));
