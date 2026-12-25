// Встраивает файлы интерфейса в Worker: у него нет файловой системы.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../public/', import.meta.url);
const files = Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(new URL(name, dir), 'utf8')]));
writeFileSync(new URL('../worker/public.gen.js', import.meta.url), `export default ${JSON.stringify(files)};\n`);
