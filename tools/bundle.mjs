// Writes the fonts, styling and icons into index.html, so the page needs nothing from the internet.
// index.html is the source and stays directly editable. Run this only after using a new Tailwind
// class or icon:   npm install && npm run bundle
// `npm run bundle -- --check` changes nothing and fails if index.html is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const postcss = require(require.resolve('postcss', { paths: [require.resolve('tailwindcss')] }));
const tailwind = require('tailwindcss');
const lucide = require('lucide');

const FILE = fileURLToPath(new URL('../index.html', import.meta.url));

const TAILWIND = {
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        surface: { 950: '#050507', 900: '#0c0c10', 850: '#141419', 800: '#1e1e26', 700: '#2a2a35' },
      },
    },
  },
};

function fonts() {
  const face = (family, weights, pkg, file) => {
    const data = readFileSync(require.resolve(`@fontsource-variable/${pkg}/files/${file}`)).toString('base64');
    return `@font-face{font-family:'${family}';font-style:normal;font-weight:${weights};font-display:block;src:url(data:font/woff2;base64,${data}) format('woff2')}`;
  };
  return `<style>
/* Inter: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter).
   JetBrains Mono: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono).
   Both under the SIL Open Font License 1.1: https://openfontlicense.org */
${face('Inter', '100 900', 'inter', 'inter-latin-wght-normal.woff2')}
${face('JetBrains Mono', '100 800', 'jetbrains-mono', 'jetbrains-mono-latin-wght-normal.woff2')}
</style>`;
}

async function styles(source) {
  const plugin = tailwind({ ...TAILWIND, content: [{ raw: source, extension: 'html' }] });
  const { root } = await postcss([plugin]).process('@tailwind base;@tailwind components;@tailwind utilities;', { from: undefined });
  // One rule per line keeps later diffs readable.
  root.walk((node) => {
    node.raws.before = node.parent === root ? '\n' : '';
    if (node.type === 'decl') node.raws.between = ':';
    if (node.nodes) { node.raws.between = ''; node.raws.after = ''; }
    if (node.type === 'comment' && !node.text.startsWith('!')) node.remove();
  });
  return `<style>${root.toString()}\n</style>`;
}

function icons(source) {
  const pascal = (name) => name.replace(/(\w)(\w*)(_|-|\s*)/g, (_, a, b) => a.toUpperCase() + b.toLowerCase());
  const names = new Set();
  for (const line of source.split('\n').filter((l) => l.includes('data-lucide'))) {
    for (const [, name] of line.matchAll(/["']([a-z][a-z0-9-]*)["']/g)) if (lucide.icons[pascal(name)]) names.add(name);
  }
  const lines = [...names].sort().map((n) => `      '${n}': ${JSON.stringify(lucide.icons[pascal(n)][2])},`);
  return `<script>
    // Icons from Lucide 0.460.0 (https://lucide.dev). ISC License, Copyright (c) Lucide Contributors 2022.
    // Portions Copyright (c) Cole Bemis 2013-2022 as part of Feather (MIT).
    window.lucide = { icons: {
${lines.join('\n')}
    }, createIcons() {
      const make = (tag, attrs) => {
        const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        return el;
      };
      document.querySelectorAll('[data-lucide]').forEach((old) => {
        const name = old.getAttribute('data-lucide');
        const shapes = this.icons[name];
        if (!shapes) return console.warn('Icon not bundled: ' + name + '. Run npm run bundle.');
        const own = Object.fromEntries([...old.attributes].map((a) => [a.name, a.value]));
        const svg = make('svg', {
          width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...own,
          class: [...new Set(['lucide', 'lucide-' + name, ...(own.class || '').split(/\\s+/)])].filter(Boolean).join(' '),
        });
        shapes.forEach(([tag, attrs]) => svg.appendChild(make(tag, attrs)));
        old.replaceWith(svg);
      });
    } };
  </script>`;
}

const block = (name) => new RegExp(`(<!-- bundled ${name}: made by tools/bundle.mjs, do not edit -->\\n)[\\s\\S]*?(\\n *<!-- end bundled ${name} -->)`);

const page = readFileSync(FILE, 'utf8');
let source = page;
for (const name of ['fonts', 'styles', 'icons']) {
  if (!block(name).test(page)) throw new Error(`index.html has lost its "bundled ${name}" markers`);
  source = source.replace(block(name), '$1$2');
}
const parts = { fonts: fonts(), styles: await styles(source), icons: icons(source) };
let out = source;
for (const [name, text] of Object.entries(parts)) out = out.replace(block(name), (_, a, b) => a + text + b);

if (process.argv.includes('--check')) {
  if (out !== page) {
    console.error('index.html uses styling or icons that are not bundled yet. Run: npm run bundle');
    process.exit(1);
  }
} else {
  writeFileSync(FILE, out);
  console.log(`index.html: ${Math.round(Buffer.byteLength(out) / 1024)} KB`);
}
