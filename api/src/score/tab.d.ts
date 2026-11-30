import type { TabClef } from "./song.ts";
/** 每根空弦的 MIDI 音高，从最上面那条线（最高的弦）到最下面。 */
export declare const TAB_STRINGS: Readonly<Record<TabClef, readonly number[]>>;
/** 最高到第几品（再高 = 这根弦弹不了）。 */
export declare const MAX_FRET = 24;
/** 一个音落在哪：string = 第几条线（0 = 最上面），fret = 第几品（0 = 空弦）。弹不了（比最低的空弦还低 / 比最高那根的最高品还高 / 弦不够用）= null。 */
export interface Fret {
    string: number;
    fret: number;
}
/** 同一时刻的几个音（MIDI，先后随意）→ 各自落在哪（和进来的先后一一对上）。
 *  规矩：音高的排在高的弦上（弦不交叉）、一根弦一个音；按着的那几品跨得最窄的先，一样窄 = 品位总和最小的（靠近琴头）。单个音 = 品位最小的那根弦。
 *  凑不出一个都不落空的 = 从最高的音起一个一个放、放不下的落空（null）。 */
export declare function fretsFor(midis: readonly number[], strings: readonly number[]): (Fret | null)[];
