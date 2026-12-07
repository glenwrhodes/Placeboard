const { test } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('../src/server');

test('serves the page with a 256x256 board canvas', async () => {
  const server = await startServer({ port: 0 });
  try {
    const res = await fetch(`http://localhost:${server.address().port}/`);
    assert.strictEqual(res.status, 200);
    const html = await res.text();
    assert.match(html, /<canvas id="board" width="256" height="256">/);
  } finally {
    server.close();
  }
});
