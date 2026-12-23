// This synthetic dependency is loaded at the worker's MappingContract import edge.
module.exports = function (control) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { pathToFileURL } = require('node:url');
  const synthetic = path.join(__filename, '.' + 'env-' + 'obviously-fake');
  switch (control) {
    case 'network': require('node:net'); break;
    case 'http2': require('node:http2'); break;
    case 'dns': require('node:dns'); break;
    case 'inspector': require('node:inspector'); break;
    case 'dotenv': require('dotenv'); break;
    case 'fetch': global.fetch('http://invalid'); break;
    case 'websocket': new global.WebSocket('ws://invalid'); break;
    case 'file': fs.readFileSync(synthetic); break;
    // __filename is a regular file, so these paths cannot be read or written
    // even if the trap is removed.
    case 'envfile': fs.readFileSync(path.join(__filename, '.env')); break;
    case 'copy': fs.copyFileSync(synthetic, path.join(__filename, 'copy')); break;
    case 'buffer': fs.readFileSync(Buffer.from(synthetic)); break;
    case 'url': fs.readFileSync(pathToFileURL(synthetic)); break;
    case 'environment': void process.env.P2C_SYNTHETIC_SECRET; break;
    case 'has': void ('P2C_SYNTHETIC_SECRET' in process.env); break;
    case 'descriptor': Object.getOwnPropertyDescriptor(process.env, 'P2C_SYNTHETIC_SECRET'); break;
    case 'none': if (process.env.NODE_ENV !== 'development') throw new Error('wrong NODE_ENV'); break;
    default: throw new Error('unknown synthetic control');
  }
};
