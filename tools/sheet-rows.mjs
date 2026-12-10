// 調べもの用：「施設 部屋」の名前から、施設シートの行番号（1から数える）を出す
//   入力は tools/sheet-rows-input.json（{ 区・市: ["施設 部屋", …] }）。結果は ROWS <区・市> <JSON> の1行でログに出す
import fs from 'node:fs/promises';
import { sheetRowNumbers } from '../roominfo.mjs';
const input = JSON.parse(await fs.readFile(new URL('./sheet-rows-input.json', import.meta.url), 'utf8'));
for (const [ward, names] of Object.entries(input)) {
  const rows = await sheetRowNumbers(ward, names);
  console.log(`ROWS ${ward} ${JSON.stringify(rows)}`);
}
