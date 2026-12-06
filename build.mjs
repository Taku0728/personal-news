import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./', import.meta.url));
const types = {
  '.txt': 'text/plain; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const assets = {};
async function collect(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const pathname = prefix + '/' + entry.name;
    const filename = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collect(filename, pathname);
      continue;
    }
    const type = types[extname(filename)];
    if (!entry.isFile() || !type) throw new Error('未対応の配信用ファイル: ' + pathname);
    const binary = !type.startsWith('text/') && !['.webmanifest', '.json', '.svg'].includes(extname(filename));
    const buffer = await readFile(filename);
    assets[pathname] = { type, binary, data: buffer.toString(binary ? 'base64' : 'utf8') };
  }
}

await collect(join(root, 'public'));
if (!assets['/index.html']) throw new Error('入口のHTMLがありません');
for (const path of ['/reader.js','/style.css']) {
  const version = createHash('sha256').update(assets[path].data).digest('hex').slice(0,12);
  assets['/index.html'].data = assets['/index.html'].data.replace('"'+path+'"','"'+path+'?v='+version+'"');
}
const modules = ['feeds.mjs', 'shortlist.mjs', 'scoring.mjs', 'selection.mjs', 'worker.mjs'];
const program = (await Promise.all(modules.map(name => readFile(join(root, name), 'utf8')))).join('\n');
const dist = join(root, 'dist');
await mkdir(join(dist, 'server'), { recursive: true });
await mkdir(join(dist, '.openai'), { recursive: true });
const bundle = 'const ASSETS = ' + JSON.stringify(assets) + ';\n' + program;
await writeFile(join(dist, 'server/index.js'), bundle);
if (!process.argv.includes('--local')) {
  const manifest = JSON.parse(await readFile(join(root, '.openai/hosting.json'), 'utf8'));
  if (!manifest.project_id || manifest.d1 !== 'DB' || !manifest.capabilities?.includes('mcp')) {
    throw new Error('自分のSiteのID・DB・MCPを .openai/hosting.json に設定してください');
  }
  await cp(join(root, '.openai/hosting.json'), join(dist, '.openai/hosting.json'));
}
await cp(join(root, 'drizzle'), join(dist, '.openai/drizzle'), { recursive: true });
