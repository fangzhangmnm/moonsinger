// test/e2e/sound-download.mjs —— 真浏览器 E2E：第一次挑 GS 乐器要下 32 MB 音源库时（v0.18.4）。
// created 2026-11-30 by Claude Opus 5.5（user 11-30：「每点一次都会再发一次下载请求」「「选这个」按钮上直接显示「下载中 37%」」）。
// 守：下载挂着时「选这个」写「下载中 N%」；连点几次只发一次音源请求（同一个文件同时只下一份）。音源请求一律挂住不回（不真下 32 MB）。
// 跑：先 npm run build，再 npm run serve（8710），再 node test/e2e/sound-download.mjs（MS_E2E_BASE 可改地址）
import { chromium } from "./pw.mjs";
let pass = 0, fail = 0;
const check = (ok, name, extra = "") => { if (ok) pass++; else fail++; console.log(`  ${ok ? "✓" : "✗"} ${name}${extra ? "  " + extra : ""}`); };
const PIANO = "Q5994";
const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1100, height: 900 } })).newPage(); const errs = []; p.on("pageerror", (e) => errs.push(e.message));
let sf2 = 0; await p.route(/\.sf2(\.part-\d+)?(\?|$)/, () => { sf2++; /* 挂住不回 */ });
await p.goto(process.env.MS_E2E_BASE ?? "http://127.0.0.1:8710/"); await p.waitForTimeout(800);
await p.click(".pad-key[data-k] >> nth=0"); await p.waitForTimeout(100);
await p.click("#score text.part-name"); await p.waitForTimeout(200); await p.click('.track-card [data-v="inst"]'); await p.waitForTimeout(300);
await p.click('.ip-btns [data-v="finder"]'); await p.waitForSelector(".finder-list .finder-group-h"); await p.waitForTimeout(300);
const n = await p.$$eval(".finder-group", (gs) => gs.length);
for (let k = 0; k < n && !(await p.$(`.inst-row[data-c="${PIANO}"]`)); k++) {
  if (!(await p.$eval(`.finder-group[data-g="${k}"]`, (g) => g.classList.contains("is-open")))) { await p.click(`.finder-group[data-g="${k}"] > .finder-group-h`); await p.waitForTimeout(60); }
}
await p.click(`.inst-row[data-c="${PIANO}"]`); await p.waitForTimeout(400);
const cast = `.prov[data-p^="${PIANO}|"] [data-v="cast"] >> nth=0`;
await p.click(cast); await p.waitForTimeout(400);
const t1 = (await p.textContent(cast))?.trim() ?? "";
check(/下载中 \d+%/.test(t1), "点「选这个」= 按钮写「下载中 N%」", t1);
await p.click(cast); await p.waitForTimeout(300); await p.click(cast); await p.waitForTimeout(300);
check(sf2 === 1, "连点三次只发一次音源请求", `${sf2} 次`);
check(/下载中/.test((await p.textContent(cast)) ?? ""), "连点后按钮照旧写下载中");
check(errs.length === 0, "页面没有报错", errs.join(" | "));
await b.close();
console.log(`\nsound-download: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
