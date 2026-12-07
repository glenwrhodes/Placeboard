const path = require('node:path');
const express = require('express');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp() {
  const app = express();
  app.use(express.static(PUBLIC_DIR));
  return app;
}

// Starts the HTTP server. port 0 picks a free port (used by tests).
function startServer({ port = 3000 } = {}) {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(port, () => resolve(server));
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  startServer({ port }).then((server) => {
    console.log(`Placeboard running at http://localhost:${server.address().port}`);
  });
}

module.exports = { createApp, startServer };
