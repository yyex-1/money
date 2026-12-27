const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'dist');
fs.mkdirSync(out, { recursive: true });
const modules = [];
const ids = new Map();
function compile(file) {
  const resolved = require.resolve(file);
  if (ids.has(resolved)) return ids.get(resolved);
  const id = modules.length;
  ids.set(resolved, id);
  modules.push('');
  let source = fs.readFileSync(resolved, 'utf8');
  source = source.replace(/require\((['"])(\.\.?\/[^'"]+)\1\)/g, (_, quote, target) => {
    return `require(${compile(path.resolve(path.dirname(resolved), target))})`;
  });
  modules[id] = `${id}: function(module, exports, require) {\n${source}\n}`;
  return id;
}
const entry = compile(path.join(root, 'mobile-web/core-entry.cjs'));
const bundle = `/* Generated from original ledger-mp business modules; do not edit. */\n(function(){\nconst modules={${modules.join(',\n')}};\nconst cache={};\nfunction require(id){if(cache[id])return cache[id].exports;const module=cache[id]={exports:{}};modules[id](module,module.exports,require);return module.exports;}\nrequire(${entry});\n})();\n`;
fs.writeFileSync(path.join(out, 'core.bundle.js'), bundle);
for (const file of ['index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'icon.svg']) {
  fs.copyFileSync(path.join(root, 'mobile-web', file), path.join(out, file));
}
console.log(`Built ${ids.size} original modules and mobile UI into dist/`);
