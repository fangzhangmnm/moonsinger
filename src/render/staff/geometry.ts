// geometry.ts —— 五线谱这一种行的纵向（设计稿第 3.3 节末「行的画法另外给的几何纯函数」）：第几级 ↔ y、这一行的竖向锚点。只吃平数据（这一行第五线的 y、半个线间距）。
//   created 2026-11-11 by Claude Opus 5.5（谱面分家施工单 1b-7：从 engrave.ts 的 yOf / dOf 原样抽出，浮点运算的先后不变）。
import { TOP_LINE, MID_LINE, BOTTOM_LINE } from "./glyphs.ts";
import { diatonicIndex, midiOf } from "../../score/pitch.ts";
import type { GhostNote } from "../frame/ghost.ts";

/** 第 d 级（第五线 = 38、中线 34、第一线 30；每级半个线间距）在这一行的 y（px）。staffTop = 这一行第五线的 y，half = 半个线间距（px）。 */
export const yAt = (staffTop: number, d: number, half: number): number => staffTop + (TOP_LINE - d) * half;
/** y（px）→ 最近的第几级。 */
export const dAt = (staffTop: number, y: number, half: number): number => Math.round(TOP_LINE - (y - staffTop) / half);
/** 这一行的竖向锚点（px）：上沿 = 第五线、中线、下沿 = 第一线。框架的家具（声部名、色条、括号、左边的竖线、歌词基线）只认这三个。 */
export const anchors = (staffTop: number, half: number): { top: number; mid: number; bottom: number } => ({ top: yAt(staffTop, TOP_LINE, half), mid: yAt(staffTop, MID_LINE, half), bottom: yAt(staffTop, BOTTOM_LINE, half) });

// ── 主线程上的几何（设计稿第 3.3 节末：光标长什么样、鬼音符长什么样、纵向 ↔ 音高；施工单 1b-8 抽出、第二刀谱面视图改用）。只吃平数据 ──
/** 这一行五线谱自己的平数据：第五线的 y（px）、大谱表里是上（1）还是下（2）。现在就是 SystemBox 的 staffTop / staff 两个字段（挪成 RowBox.data 归第二刀）。 */
export interface StaffRowData { staffTop: number; staff: 1 | 2 }
/** 光标：从第 42 级画到第 26 级的一根竖线（谱上方两格到谱下方两格）。 */
export const caretSpan = (row: StaffRowData, half: number): { y1: number; y2: number } => ({ y1: yAt(row.staffTop, 42, half), y2: yAt(row.staffTop, 26, half) });
/** 鬼音符（「弹」时不占排版的那个音）：符头的 y + 要画的加线（谱下方从第 28 级往下、谱上方从第 40 级往上，到这个音为止）。d = 谱上的第几级（已带谱号 / 八度线的位移）。 */
export const previewAt = (row: StaffRowData, d: number, half: number): { y: number; ledgers: number[] } => {
  const ledgers: number[] = [];
  for (let k = 28; k >= d; k -= 2) ledgers.push(yAt(row.staffTop, k, half));
  for (let k = 40; k <= d; k += 2) ledgers.push(yAt(row.staffTop, k, half));
  return { y: yAt(row.staffTop, d, half), ledgers };
};
/** 五线谱的鬼音符（谱面分家第四刀 4-6 从 score-view 搬来，画法不变）：x 处一个符头 + 加线 + 升降号（svg 片段，盖在谱上、不占排版）。 */
export function staffGhost(row: StaffRowData, x: number, notes: readonly GhostNote[], half: number): string {
  const sp = 2 * half, fs = 4 * sp, nh = 1.18 * sp, ext = 0.4 * sp, parts: string[] = [];
  for (const n of notes) {
    const d = diatonicIndex(n.p) + n.shift, pv = previewAt(row, d, half), y = pv.y;   // 符头的 y + 加线
    for (const ly of pv.ledgers) parts.push(`<line x1="${x - ext}" x2="${x + nh + ext}" y1="${ly}" y2="${ly}" stroke-width="${0.16 * sp}"/>`);
    parts.push(`<text x="${x}" y="${y}" font-family="Bravura" font-size="${fs}">\u{E0A4}</text>`);
    const acc = n.shown === null ? "" : n.shown === 1 ? "\u{E262}" : n.shown === -1 ? "\u{E260}" : n.shown === 2 ? "\u{E263}" : n.shown === -2 ? "\u{E264}" : "\u{E261}";   // 0 = 还原号
    if (acc) parts.push(`<text x="${x - 1.2 * sp}" y="${y}" font-family="Bravura" font-size="${fs}">${acc}</text>`);
  }
  return parts.join("");
}
/** 纵向 = 音高（五线谱有、简谱没有）：这个 y 是第几级；竖着拖了 dy（px，往下为正）是几级（半个线间距一级）。 */
export const pitchAxis = {
  stepAt: (row: StaffRowData, y: number, half: number): number => dAt(row.staffTop, y, half),
  stepsOfDrag: (dy: number, half: number): number => Math.round(-dy / half),
};
/** 选区带的上沿：第 44 级（谱上方三格）。 */
export const bandTop = (row: StaffRowData, half: number): number => yAt(row.staffTop, 44, half);


// ── 六线谱 / 四线谱的行（v0.18.0，Claude Fable 5.2）：同一套画法，行身更高（一根弦一条线、隔 1.5 个线间距），没有「纵向 = 音高」（不竖拖改音高） ──
import { tabBottom, tabSpots } from "./measure.ts";
/** n 根弦的行的几何：竖向锚点（上沿 = 最上面那条线、下沿 = 最下面那条）、光标、鬼音符（品位数字）。strings = 这种行的定弦。 */
export const tabGeometry = (strings: readonly number[]) => {
  const n = strings.length, bot = tabBottom(n), mid = (TOP_LINE + bot) / 2;
  return {
    anchors: (staffTop: number, half: number): { top: number; mid: number; bottom: number } => ({ top: yAt(staffTop, TOP_LINE, half), mid: yAt(staffTop, mid, half), bottom: yAt(staffTop, bot, half) }),
    caretSpan: (row: StaffRowData, half: number): { y1: number; y2: number } => ({ y1: yAt(row.staffTop, TOP_LINE + 4, half), y2: yAt(row.staffTop, bot - 4, half) }),
    ghost: (row: StaffRowData, x: number, notes: readonly GhostNote[], half: number): string => {
      const sp = 2 * half, fs = 1.5 * sp, spots = tabSpots(notes.map((g) => midiOf(g.p)), strings);
      return spots.map((s) => `<text x="${x + 0.6 * sp}" y="${yAt(row.staffTop, s.pos, half) + fs * 0.36}" font-size="${fs}" font-weight="600" text-anchor="middle">${s.fret === null ? "?" : s.fret}</text>`).join("");
    },
  };
};
