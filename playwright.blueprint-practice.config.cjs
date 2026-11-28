/* global require, module */
const { defineConfig } = require('@playwright/test');
const fs = require('node:fs');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
module.exports = defineConfig({ testDir: './tests/e2e', testMatch: ['blueprint-practice.spec.cjs', 'blueprint-practice-curriculum.spec.cjs'], workers: 1, reporter: 'line', timeout: 240000, expect: { timeout: 15000 }, use: { headless: true, actionTimeout: 20000, navigationTimeout: 30000, launchOptions: { executablePath: fs.existsSync(edge) ? edge : undefined } } });
