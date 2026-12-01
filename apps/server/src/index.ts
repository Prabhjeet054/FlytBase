import Fastify from 'fastify';
import { Server } from 'socket.io';
import { SHARED_OK, sharedPackageName } from '@lir/shared';

const port = 3001;
const host = '0.0.0.0';

const app = Fastify({ logger: true });

app.get('/health', async () => ({
  ok: true,
  service: 'server',
  shared: sharedPackageName,
  sharedOk: SHARED_OK,
}));

const io = new Server(app.server);

io.on('connection', (socket) => {
  socket.emit('ready', { shared: sharedPackageName });
});

await app.listen({ port, host });
