// 把 HTML 裡的每個 section.card 輸出成 PNG。在專案根目錄執行：
//   node threads-post/render.mjs              → cards.html   → threads-post/01.png…
//   node threads-post/render.mjs gallery.html → gallery.html → threads-post/gallery/01.png…
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? 'cards.html';
const out = file === 'cards.html' ? dir : path.join(dir, path.basename(file, '.html'));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
await page.goto(pathToFileURL(path.join(dir, file)).href, { waitUntil: 'load' });
const cards = await page.locator('section.card').all();
for (const [i, card] of cards.entries()) {
  await card.screenshot({ path: path.join(out, `${String(i + 1).padStart(2, '0')}.png`) });
}
await browser.close();
console.log(`rendered ${cards.length} cards → ${out}`);
