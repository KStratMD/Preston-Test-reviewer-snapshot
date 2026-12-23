// Test-only process harness; the actual servers and stores are created in this process.
require('ts-node').register({ transpileOnly: true, project: 'tsconfig.dev.json' });
const ordinary = process.argv[2] === 'ordinary';
let server;
if (ordinary) {
  const { createWorkbenchServer } = require('../../../../src/blueprint/workbench/server');
  const { createWorkbenchApi } = require('../../../../src/blueprint/workbench/api');
  const { SessionStore } = require('../../../../src/blueprint/workbench/sessions');
  const { defaultAuthoringDeps } = require('../../../../src/blueprint/engagement/authoring');
  const api = createWorkbenchApi({ store: new SessionStore(), authoring: defaultAuthoringDeps, now: () => new Date().toISOString(), runner: { run: async () => {}, terminateFor: async () => {} } });
  server = createWorkbenchServer({ api });
} else {
  const { createPracticeServer } = require('../../../../src/blueprint/practice/server');
  server = createPracticeServer({ assetDir: process.argv[3] });
}
server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('disconnect', () => { server.closeAllConnections(); server.close(); });
