'use strict';
function satisfiesFloor(version) {
  var match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(version);
  if (!match) return false;
  var major = Number(match[1]);
  return major >= 24 || (major === 22 && Number(match[2]) >= 13);
}
function requireSupportedNode(version, stderr) {
  if (typeof version === 'undefined') version = process.versions.node;
  if (typeof stderr === 'undefined') stderr = process.stderr;
  if (satisfiesFloor(version)) return true;
  stderr.write('Squire Blueprint needs Node ^22.13.0 || >=24 (found ' + version + ').\n');
  return false;
}
module.exports = { satisfiesFloor: satisfiesFloor, requireSupportedNode: requireSupportedNode };
