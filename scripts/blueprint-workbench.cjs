'use strict';
// Explicit local-only entry point. Never imported by production boot.
const path = require('node:path');
require('ts-node').register({ transpileOnly: true, project: path.resolve(__dirname, '../tsconfig.dev.json') });
require('../src/blueprint/standalone/launch.ts').launch('workbench');
