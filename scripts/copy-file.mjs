/**
 * Кроссплатформенное копирование файла: `node scripts/copy-file.mjs <from> <to>`.
 * Заменяет `cp` в npm-скриптах — на Windows `cp` нет.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [from, to] = process.argv.slice(2);

if (!from || !to) {
  console.error('Использование: node scripts/copy-file.mjs <from> <to>');
  process.exit(1);
}

const source = path.resolve(root, from);
const target = path.resolve(root, to);

if (!fs.existsSync(source)) {
  console.error(`Не найден файл: ${source}`);
  process.exit(1);
}

fs.copyFileSync(source, target);
const kb = (fs.statSync(target).size / 1024).toFixed(0);
console.log(`Готово: ${target} (${kb} КБ)`);
