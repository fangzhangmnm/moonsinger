// tab.ts —— 六线谱 / 四线谱：定弦 + 一个音落在哪根弦的第几品。纯函数（node 测试 test/tab.test.ts）。created 2026-11-29 by Claude Fable 5.2
// user 2026-11-29：「moonsinger 支持一下六线谱 作为五线谱模式的一个谱号模式，然后支持的乐器默认自动换。先做能做的，其他各种演奏记号可以慢慢弄」
//   「四线方便的话也可以一起做一下」「四和六是谱号，类似高音低音谱号」。
// 只管画：歌里存的照旧是实际音高，哪根弦第几品每次现算、不存。定弦由谱号定（同高音谱号定了 G 线在哪）：
//   TAB6 = 标准吉他 E2 A2 D3 G3 B3 E4，TAB4 = 标准贝斯 E1 A1 D2 G2。谱上最上面那条线 = 最细（最高）的那根弦。
import type { TabClef } from "./song.ts";

/** 每根空弦的 MIDI 音高，从最上面那条线（最高的弦）到最下面。 */
export const TAB_STRINGS: Readonly<Record<TabClef, readonly number[]>> = { TAB6: [64, 59, 55, 50, 45, 40], TAB4: [43, 38, 33, 28] };
/** 最高到第几品（再高 = 这根弦弹不了）。 */
export const MAX_FRET = 24;
/** 一个音落在哪：string = 第几条线（0 = 最上面），fret = 第几品（0 = 空弦）。弹不了（比最低的空弦还低 / 比最高那根的最高品还高 / 弦不够用）= null。 */
export interface Fret { string: number; fret: number }

/** 同一时刻的几个音（MIDI，先后随意）→ 各自落在哪（和进来的先后一一对上）。
 *  规矩：音高的排在高的弦上（弦不交叉）、一根弦一个音；按着的那几品跨得最窄的先，一样窄 = 品位总和最小的（靠近琴头）。单个音 = 品位最小的那根弦。
 *  凑不出一个都不落空的 = 从最高的音起一个一个放、放不下的落空（null）。 */
export function fretsFor(midis: readonly number[], strings: readonly number[]): (Fret | null)[] {
  const order = midis.map((m, i) => ({ m, i })).sort((a, b) => b.m - a.m);   // 高 → 低
  const n = order.length, S = strings.length, out: (Fret | null)[] = new Array(n).fill(null);
  const fretAt = (m: number, s: number): number | null => { const f = m - strings[s]!; return f >= 0 && f <= MAX_FRET ? f : null; };
  let best: number[] | null = null, bestCost = Infinity;
  const pick: number[] = [];
  const walk = (k: number, from: number): void => {
    if (k === n) {
      const fs = pick.map((s, j) => order[j]!.m - strings[s]!), held = fs.filter((f) => f > 0);
      const span = held.length ? Math.max(...held) - Math.min(...held) : 0, cost = span * 1000 + fs.reduce((a, f) => a + f, 0);
      if (cost < bestCost) { bestCost = cost; best = pick.slice(); }
      return;
    }
    for (let s = from; s <= S - (n - k); s++) { if (fretAt(order[k]!.m, s) === null) continue; pick.push(s); walk(k + 1, s + 1); pick.pop(); }
  };
  if (n <= S) walk(0, 0);
  if (best) { (best as number[]).forEach((s, j) => { out[order[j]!.i] = { string: s, fret: order[j]!.m - strings[s]! }; }); return out; }
  const used = new Set<number>();   // 凑不齐：能放几个放几个
  for (const { m, i } of order) {
    let bs = -1, bf = Infinity;
    for (let s = 0; s < S; s++) { if (used.has(s)) continue; const f = fretAt(m, s); if (f !== null && f < bf) { bf = f; bs = s; } }
    if (bs >= 0) { used.add(bs); out[i] = { string: bs, fret: bf }; }
  }
  return out;
}
