'use strict';

const { ensureBuilt, run } = require('./run');

if (Number(process.versions.node.split('.')[0]) < 24) {
  throw new Error('Node.js 24 or later is required.');
}

ensureBuilt();
run({ reveal: !process.argv.includes('--background'), autoBuild: false });
