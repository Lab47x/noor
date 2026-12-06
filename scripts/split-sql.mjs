// Split a .sql file into statements (respects quotes, dollar quotes and comments).
// Usage: node scripts/split-sql.mjs db/migrations/0001_core.sql > statements.json
import fs from 'node:fs';

export function splitSql(src) {
  const out = [];
  let buf = '', i = 0, dollar = null, quote = null;
  while (i < src.length) {
    const ch = src[i], two = src.slice(i, i + 2);
    if (!dollar && !quote && two === '--') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl + 1; buf += '\n'; continue; }
    if (!dollar && !quote && two === '/*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; continue; }
    if (!quote && ch === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(src.slice(i));
      if (m) { if (!dollar) dollar = m[0]; else if (dollar === m[0]) dollar = null; buf += m[0]; i += m[0].length; continue; }
    }
    if (!dollar && (ch === "'" )) {
      if (quote === "'") { if (src[i + 1] === "'") { buf += "''"; i += 2; continue; } quote = null; }
      else if (!quote) quote = "'";
    }
    if (!dollar && !quote && ch === ';') { const s = buf.trim(); if (s) out.push(s); buf = ''; i++; continue; }
    buf += ch; i++;
  }
  const s = buf.trim(); if (s) out.push(s);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  if (!file) { console.error('usage: split-sql.mjs <file.sql>'); process.exit(1); }
  process.stdout.write(JSON.stringify(splitSql(fs.readFileSync(file, 'utf8')), null, 2) + '\n');
}
