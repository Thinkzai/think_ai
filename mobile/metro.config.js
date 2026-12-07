const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// mobile/frontend is a separate web project (with its own node_modules) that the
// app never imports. Crawling and watching it made Metro time out on startup
// ("Failed to start watch mode"), especially on slow synced folders.
const escape = (p) => p.replace(/[/\\]/g, '[/\\\\]').replace(/\./g, '\\.');
const frontendDir = new RegExp(`^${escape(path.join(__dirname, 'frontend'))}[/\\\\].*`);
const existing = config.resolver.blockList;
config.resolver.blockList = [
  ...(Array.isArray(existing) ? existing : existing ? [existing] : []),
  frontendDir,
];

module.exports = config;
