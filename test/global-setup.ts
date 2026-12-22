// Gives the test run a database: an in-memory PGlite (the same engine as the desktop app) reached over TCP on
// 127.0.0.1, unless TEST_DATABASE_URL points at another local Postgres. No Postgres install is needed.
import net from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

export default async function setup() {
  if (process.env.TEST_DATABASE_URL) return;
  const db = new PGlite('memory://');
  await db.waitReady;
  const port = await freePort();
  const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port, maxConnections: 8 });
  await server.start();
  process.env.NOOR_TEST_PGLITE = '1';
  process.env.TEST_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  return async () => {
    await server.stop();
    await db.close();
  };
}
