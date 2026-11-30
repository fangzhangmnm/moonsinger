import { type SoundEntry } from "../gm/sounds.gen.ts";
import type { GmCandidate } from "../format/project.ts";
export interface SoundSources {
    /** 设置里填的音源库来源（这次打开里有效；空 = 出厂默认）。 */
    source: string;
    /** 逐个试的地址：同一个网站下的 pwa-sounds/ 先，再设置里的。 */
    bases(): string[];
    /** 从音源库拿一个文件：逐个地址试，流式读（报进度），到手对目录里钉的 sha256（不对 = 不用、报出来）；核过才留在设备上。 */
    fetchSound(e: SoundEntry, onProgress: (done: number) => void): Promise<Uint8Array>;
    /** 拿到一个 SoundFont 候选的子集字节（弱引用解析链）；都找不到 = 抛错。 */
    resolveGmBytes(g: GmCandidate): Promise<Uint8Array>;
    /** 本次打开里解析到 / 加进来的子集（subsetSha256 → 字节）：keep = 记下（马上能响）；drop = 忘掉（人给了新文件，下次重新解析）。 */
    session: {
        keep(sha256: string, bytes: Uint8Array): void;
        drop(sha256: string): void;
        has(sha256: string): boolean;
        get(sha256: string): Uint8Array | undefined;
    };
}
/** 从一个镜像拿一个文件（正好 bytes 字节）：先要整个文件；拿不到再按「切片」约定拼：<文件>.part-000、.part-001…，每片 PART_BYTES，
 *  按序接上就是原文件（腾讯云 EdgeOne 镜像单文件有上限，超过 24 MiB 的在那边是切开放的；pwa-sounds README。added by Claude Opus 5.5 2026-11-28）。
 *  调用方照样核整文件 sha256，所以切不切对信任没影响。 */
export declare function fetchFromMirror(base: string, file: string, bytes: number, onProgress: (done: number) => void, stallMs?: number): Promise<Uint8Array>;
/** 下载这么久一个字节都没来 = 这个地址放弃、换下一个（v0.18.4；user 11-30「长时间没有进展就换下一个下载地址，并显示提示」）。 */
export declare const STALL_MS = 20000;
export declare function createSoundSources(o: {
    progress(msg: string): void; /** 报错里提到的「谁」：光标所在声部的名字（原来的措辞）。 */
    roleLabel(): string;
    /** 这个音源库条目被人在设置里删了（v0.17.25）：解析链自动去拿整包那一步不下载、报「被删了」。人自己点的 fetchSound 不拦（那就是装回来）。 */ removed?(entryId: string): boolean;
    /** 真的要联网下载一个音源库文件时（设备上没有）：pct = 0–100 跟着走，null = 下完 / 失败（v0.18.1；user 2026-11-29「让吉他上场的那一下卡…也许反而是因为在下载sf2？」→「改，推」）。宿主拿它明着说一行。
     *  note = 换地址时说一句为什么（v0.18.4：某个地址太久没进展，换下一个）。 */ downloading?(e: SoundEntry, pct: number | null, note?: string): void;
    /** 测试用：卡住多久算卡住（毫秒）。 */ stallMs?: number;
}): SoundSources;
