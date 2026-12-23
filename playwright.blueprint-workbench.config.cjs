/* global require, module */
const { defineConfig } = require('@playwright/test');
const fs = require('node:fs');
// This test-only hook redirects only the named synthetic timeout marker.
require('./tests/fixtures/blueprint-workbench/timeout-preload.cjs');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
module.exports = defineConfig({testDir:'./tests/e2e',testMatch:['blueprint-workbench.spec.cjs','blueprint-workflows.spec.cjs'],workers:1,reporter:'line',timeout:30000,use:{headless:true,launchOptions:{executablePath:fs.existsSync(edge) ? edge : undefined}}});
