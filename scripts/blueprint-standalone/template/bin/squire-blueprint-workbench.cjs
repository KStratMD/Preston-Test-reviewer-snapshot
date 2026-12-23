#!/usr/bin/env node
(function () { if (!require('./node-check.cjs').requireSupportedNode()) { process.exitCode = 1; return; } require('../lib/blueprint/standalone/launch.js').launch('workbench'); })();
