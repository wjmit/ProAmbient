// Answers requests for the app's real address with the local files, so nothing has to be online.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const HOME = 'https://wjmit.github.io/ProAmbient/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json' };

function answer(route, base = HOME, edit = (html) => html) {
  const name = route.request().url().split(/[?#]/)[0].replace(base, '') || 'index.html';
  const file = path.join(ROOT, name);
  if (!fs.existsSync(file)) return route.fulfill({ status: 404 });
  let body = fs.readFileSync(file);
  if (name === 'index.html') body = edit(body.toString());
  return route.fulfill({ contentType: TYPES[path.extname(name)], body });
}

module.exports = { ROOT, HOME, answer };
