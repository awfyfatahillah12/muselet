'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { seedData, demoData } = require('./seed');

// Tiny JSON store. One file, atomic-ish write via tmp+rename, no dependencies.
// MUSELET_DATA_DIR lets tests point at a temp directory.
function createStore(dataDir) {
  const dir = dataDir || process.env.MUSELET_DATA_DIR || path.join(__dirname, '..', 'data');
  const file = path.join(dir, 'store.json');
  let data = null;

  function load() {
    if (data) return data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      data = seedData();
      save();
    }
    return data;
  }

  function save() {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  function reset() {
    data = seedData();
    save();
    return data;
  }

  // Explicitly load the clearly-labeled fictional demo dataset.
  function loadDemo() {
    data = demoData();
    save();
    return data;
  }

  return { load, save, reset, loadDemo, file, dir };
}

module.exports = { createStore };
