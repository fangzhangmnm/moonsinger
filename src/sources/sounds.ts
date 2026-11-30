// sounds.ts —— 音源从哪来 + 弱引用怎么解析（家族音源库 pwa-sounds = 黄线白名单 ③：只读 GET、到手核目录钉的 sha256；ADR-0006 ③ 反弃坑：出厂预填、设置里能改）。
// created 2026-10-15 by Claude Fable 5.1（刀 4 音源来源接缝：从 src/app/main.ts 原样搬来，行为不变；user 2026-10-08「我后悔自动 embed 音源了，改成弱引用吧，app 可以自己找吗」）。
//   解析链：歌里嵌的 → 本次已解析的（session）→ 设备留着的子集 → 设备留着的整包 / 家族音源库（按整包 sha256 对条目）→ 切子集核 sha256 → 都没有 = 抛错（没人上场、报出来、人换；不替补）。
import { _t } from "../i18n/index.ts";
import { SOUNDS, SOUNDS_MIRRORS, SOUNDS_SOURCE_DEFAULT, type SoundEntry } from "../gm/sounds.gen.ts";
import { cachedSound, rememberSound } from "../gm/sound-cache.ts";
import { subsetSf2 } from "../gm/sf2-subset.ts";
import type { GmCandidate } from "../format/project.ts";
import { sha256Hex } from "./sha256.ts";
import { getBytes, stallWatch, StallError } from "../resources.ts";
import { LibRemovedError } from "./removed.ts";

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
  session: { keep(sha256: string, bytes: Uint8Array): void; drop(sha256: string): void; has(sha256: string): boolean; get(sha256: string): Uint8Array | undefined };
}

const hostOf = (u: string): string => { try { return new URL(u).host; } catch { return u; } };
/** 音源镜像的切片大小（pwa-sounds README：超过它的文件在有单文件上限的镜像上切成 .part-NNN）。 */
const PART_BYTES = 24 * 1024 * 1024;
/** 从一个镜像拿一个文件（正好 bytes 字节）：先要整个文件；拿不到再按「切片」约定拼：<文件>.part-000、.part-001…，每片 PART_BYTES，
 *  按序接上就是原文件（腾讯云 EdgeOne 镜像单文件有上限，超过 24 MiB 的在那边是切开放的；pwa-sounds README。added by Claude Opus 5.5 2026-11-28）。
 *  调用方照样核整文件 sha256，所以切不切对信任没影响。 */
export async function fetchFromMirror(base: string, file: string, bytes: number, onProgress: (done: number) => void, stallMs = STALL_MS): Promise<Uint8Array> {
  const out = new Uint8Array(bytes);
  try { await streamInto(`${base}/${file}`, out, 0, bytes, onProgress, stallMs); return out; }
  catch (whole) {
    if (bytes <= PART_BYTES || whole instanceof StallError) throw whole;   // 卡住了 = 这个地址不行，不再试切片（直接换下一个地址）
    let o = 0;
    for (let i = 0; o < bytes; i++) o = await streamInto(`${base}/${file}.part-${String(i).padStart(3, "0")}`, out, o, Math.min(bytes, o + PART_BYTES), onProgress, stallMs);
    return out;
  }
}
/** 下载这么久一个字节都没来 = 这个地址放弃、换下一个（v0.18.4；user 11-30「长时间没有进展就换下一个下载地址，并显示提示」）。 */
export const STALL_MS = 20_000;
/** 把一个地址的字节流式写进 out[from, to)；长度必须正好 to - from。返回 to。stallMs 毫秒没有新字节 = 抛 StallError。 */
async function streamInto(url: string, out: Uint8Array, from: number, to: number, onProgress: (done: number) => void, stallMs: number): Promise<number> {
  const w = stallWatch(stallMs);
  try {
    const res = await fetch(url, { signal: w.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    w.poke();
    let o = from;
    const rd = res.body?.getReader();
    if (!rd) { const b = new Uint8Array(await res.arrayBuffer()); if (from + b.length > to) throw new Error(_t("比目录里说的大")); out.set(b, from); o = from + b.length; onProgress(o); }
    else for (;;) { const { done, value } = await rd.read(); if (done) break; w.poke(); if (o + value.length > to) throw new Error(_t("比目录里说的大")); out.set(value, o); o += value.length; onProgress(o); }
    if (o !== to) throw new Error(_t("大小不对（{o} ≠ {bytes}）", { o: o - from, bytes: to - from }));
    return o;
  } catch (e) { if (w.fired) throw new StallError(stallMs); throw e; }
  finally { w.stop(); }
}

export function createSoundSources(o: { progress(msg: string): void; /** 报错里提到的「谁」：光标所在声部的名字（原来的措辞）。 */ roleLabel(): string;
  /** 这个音源库条目被人在设置里删了（v0.17.25）：解析链自动去拿整包那一步不下载、报「被删了」。人自己点的 fetchSound 不拦（那就是装回来）。 */ removed?(entryId: string): boolean;
  /** 真的要联网下载一个音源库文件时（设备上没有）：pct = 0–100 跟着走，null = 下完 / 失败（v0.18.1；user 2026-11-29「让吉他上场的那一下卡…也许反而是因为在下载sf2？」→「改，推」）。宿主拿它明着说一行。
   *  note = 换地址时说一句为什么（v0.18.4：某个地址太久没进展，换下一个）。 */ downloading?(e: SoundEntry, pct: number | null, note?: string): void;
  /** 测试用：卡住多久算卡住（毫秒）。 */ stallMs?: number }): SoundSources {
  // 音源库（pwa-sounds）同样一套：先找同源 pwa-sounds/，再用设置里的；只在这次打开里有效
  let source = SOUNDS_SOURCE_DEFAULT;
  const bases = () => [...new Set([new URL("pwa-sounds", location.href).href, source.trim().replace(/\/+$/, "") || SOUNDS_SOURCE_DEFAULT, ...SOUNDS_MIRRORS])];   // 最后是出厂的家族镜像（腾讯 → GitHub；2026-11-28）
  /** 弱引用解析到的子集（本次打开；subsetSha256 → 字节）。 */
  const session = new Map<string, Uint8Array>();
  /** 从音源库拿一个文件：逐个地址试，流式读（报进度），到手对目录里钉的 sha256（不对 = 不用、报出来）。 */
  /** 正在下的（sha256 → 那一次下载 + 谁在等进度）：同一个文件同时只下一份，多点几次共用这一份（v0.18.4；user 11-30「每点一次都会再发一次下载请求」）。 */
  const inflight = new Map<string, { p: Promise<Uint8Array>; listeners: Set<(done: number) => void>; done: number }>();
  async function fetchSound(e: SoundEntry, onProgress: (done: number) => void): Promise<Uint8Array> {
    const hit = await cachedSound(e.sha256); if (hit) return hit;   // 本次内存 / 持久缓存 `pwa-sounds`（user「可以缓存指定的包，不然没网的时候很麻烦」）
    const cur = inflight.get(e.sha256);
    if (cur) { cur.listeners.add(onProgress); if (cur.done) onProgress(cur.done); try { return await cur.p; } finally { cur.listeners.delete(onProgress); } }
    const job = { p: null as unknown as Promise<Uint8Array>, listeners: new Set([onProgress]), done: 0 };
    job.p = fetchShared(e, (d) => { job.done = d; for (const f of job.listeners) f(d); }).finally(() => inflight.delete(e.sha256));
    inflight.set(e.sha256, job);
    return job.p;
  }
  async function fetchShared(e: SoundEntry, report: (done: number) => void): Promise<Uint8Array> {
    let last = "", pct = 0;
    const sameSite = bases()[0], stallMs = o.stallMs ?? STALL_MS;
    const onProgress = (d: number) => { report(d); pct = Math.min(100, Math.round((d / e.bytes) * 100)); o.downloading?.(e, pct); };
    o.downloading?.(e, 0);
    try { return await fetchNet(); } finally { o.downloading?.(e, null); }
    async function fetchNet(): Promise<Uint8Array> {
    const all = bases();
    for (const [i, base] of all.entries()) {
      try {
        let out: Uint8Array, o: number;
        if (base === sameSite) {   // 同站点那一份 = resources.ts（官网 / itch = fetch；备用版 = 文件夹里的老实脚本；2026-11-03 家族工单 A）
          out = await getBytes(`pwa-sounds/${e.file}`, { onProgress: (d) => onProgress(d), stallMs }); o = out.length;
        } else {
          out = await fetchFromMirror(base, e.file, e.bytes, onProgress, stallMs); o = out.length;
        }
        if (o !== e.bytes) throw new Error(_t("大小不对（{o} ≠ {bytes}）", { o, bytes: e.bytes }));
        const got = await sha256Hex(out);
        if (got !== e.sha256) throw new Error(_t("内容和目录里钉的不一样（sha256 {p}… ≠ {p2}…），没有用它", { p: got.slice(0, 12), p2: e.sha256.slice(0, 12) }));
        await rememberSound(e.sha256, out, true);   // 核过了才留；第一次下载就留在设备上（user「每次加乐器都会重新下一下GS」）
        return out;
      } catch (err) {
        last = `${base}：${(err as Error).message}`;
        const next = all[i + 1];   // 卡住了换下一个地址 = 明着说一句（下一个从头下，百分比回到 0）
        if (err instanceof StallError && next) o.downloading?.(e, 0, _t("{host} {why}，换成 {next} 重新下", { host: hostOf(base), why: err.message, next: hostOf(next) }));
      }
    }
    throw new Error(_t("「{name}」拿不到（试过 {p}）。最后一次：{last}。可以在设置里换音源库来源，或从本机 .sf2 文件选。", { name: e.name, p: bases().join("、"), last }));
    }
  }
  /** 拿到一个 SoundFont 候选的子集字节（契约 Sf2Source）：歌里嵌的 → 本次已解析的 → 弱引用去找整包（本次内存 / 持久缓存 / 家族音源库按整包 sha256 对条目）→ 切子集、核 sha256。
   *  都找不到 = 抛错（没人上场、报出来、人换 = 换人的窄接口）；人也可以在歌手牌里「找文件…」把整包给它。 */
  async function resolveGmBytes(g: GmCandidate): Promise<Uint8Array> {
    if (g.bytes) return g.bytes;
    if (g.path) throw new Error(_t("「{name}」的声音（{path}）没随这首歌带来", { name: g.name, path: g.path }));
    const have = session.get(g.subsetSha256); if (have) return have;
    const kept = await cachedSound(g.subsetSha256);   // 设备上留着的子集（自己的 .sf2 加进来时 / 解包时留的；按子集 sha256 存，取出来核过）
    if (kept) { session.set(g.subsetSha256, kept); return kept; }
    let bank = await cachedSound(g.origin.fileSha256);
    if (!bank) {
      const e = Object.values(SOUNDS).find((x) => x.sha256 === g.origin.fileSha256);
      if (e && o.removed?.(e.id)) throw new LibRemovedError("gs");   // 被人删了 = 不自己下回来（v0.17.25）
      if (e) { try { bank = await fetchSound(e, (done) => o.progress(_t("找「{name}」的声音：下载 {name2} {bytes}%", { name: g.name, name2: e.name, bytes: Math.round((done / e.bytes) * 100) }))); } finally { o.progress(""); } }
    }
    if (!bank) throw new Error(_t("「{name}」的声音没随歌带（弱引用），这台设备和家族音源库里也没有它来自的「{name2}」（sha256 {p}…）。点谱前面的「{p2}」，给它「找文件…」，或换一个「谁来演」", { name: g.name, name2: g.origin.name, p: g.origin.fileSha256.slice(0, 12), p2: o.roleLabel() }));
    const subset = subsetSf2(bank, [{ bank: g.bank, program: g.program }]), sha = await sha256Hex(subset);
    if (sha !== g.subsetSha256) throw new Error(_t("从「{name}」切出来的「{name2}」和歌里记的不一样（sha256 {p}… ≠ {p2}…），没有用它", { name: g.origin.name, name2: g.name, p: sha.slice(0, 12), p2: g.subsetSha256.slice(0, 12) }));
    session.set(g.subsetSha256, subset);
    return subset;
  }
  return {
    get source() { return source; },
    set source(v: string) { source = v.trim() || SOUNDS_SOURCE_DEFAULT; },
    bases, fetchSound, resolveGmBytes,
    session: { keep: (k, b) => { session.set(k, b); }, drop: (k) => { session.delete(k); }, has: (k) => session.has(k), get: (k) => session.get(k) },
  };
}
