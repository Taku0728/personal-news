import {mkdir, readFile, writeFile} from 'node:fs/promises';

const id = process.argv[2];
if (process.argv.length !== 3 || !id || id !== id.trim() || /[\s<>]/u.test(id)) {
  throw new Error('引数には Sites が返した実際の project_id を1つ指定してください');
}
const directory = new URL('./.openai/', import.meta.url);
const path = new URL('hosting.json', directory);
await mkdir(directory, {recursive:true});
let manifest = {};
try {
  manifest = JSON.parse(await readFile(path,'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if ((manifest.project_id && manifest.project_id !== id) || manifest.static ||
    (manifest.d1 && manifest.d1 !== 'DB')) {
  throw new Error('既存Siteの設定と一致しません。新規作成した専用Siteのソースで実行してください');
}
manifest.project_id = id;
manifest.d1 = 'DB';
manifest.capabilities = [...new Set([...(manifest.capabilities ?? []),'mcp'])];
await writeFile(path,JSON.stringify(manifest,null,2)+'\n');
