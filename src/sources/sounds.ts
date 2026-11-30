// sounds.ts —— 音源从哪来 + 弱引用怎么解析（家族音源库 pwa-sounds = 黄线白名单 ③：只读 GET、到手核目录钉的 sha256；ADR-0006 ③ 反弃坑：出厂预填、设置里能改）。
// created 2026-10-15 by Claude Fable 5.1（刀 4 音源来源接缝：从 src/app/main.ts 原样搬来，行为不变；user 2026-10-08「我后悔自动 embed 音源了，改成弱引用吧，app 可以自己找吗」）。
//   解析链：歌里嵌的 → 本次已解析的（session）→ 设备留着的子集 → 设备留着的整包 / 家族音源库（按整包 sha256 对条目）→ 切子集核 sha256 → 都没有 = 抛错（没人上场、报出来、人换；不替补）。
import { _t } from "../i18n/index.ts";
import { SOUNDS, SOUNDS_MIRRORS, SOUNDS_SOURCE_DEFAULT, type SoundEntry } from "../gm/sounds.gen.ts";
import { cachedSound, rememberSound, soundPartials } from "../gm/sound-cache.ts";
import { subsetSf2 } from "../gm/sf2-subset.ts";
import type { GmCandidate } from "../format/project.ts";
import { sha256Hex } from "./sha256.ts";
import { getBytes, resourcesInFolder } from "../resources.ts";
import { downloadMulti, type PartialStore } from "./multi-download.ts";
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

/** 下载这么久一个字节都没来 = 这个地址这次不用（v0.18.4；user 11-30「长时间没有进展就换下一个下载地址，并显示提示」）。 */
export const STALL_MS = 20_000;

export function createSoundSources(o: { progress(msg: string): void; /** 报错里提到的「谁」：光标所在声部的名字（原来的措辞）。 */ roleLabel(): string;
  /** 这个音源库条目被人在设置里删了（v0.17.25）：解析链自动去拿整包那一步不下载、报「被删了」。人自己点的 fetchSound 不拦（那就是装回来）。 */ removed?(entryId: string): boolean;
  /** 真的要联网下载一个音源库文件时（设备上没有）：pct = 0–100 跟着走，null = 下完 / 失败（v0.18.1；user 2026-11-29「让吉他上场的那一下卡…也许反而是因为在下载sf2？」→「改，推」）。宿主拿它明着说一行。
   *  note = 现在在用哪几个地址、各自多快、最近换了谁（v0.18.5：几个地址一起下）。 */ downloading?(e: SoundEntry, pct: number | null, note?: string): void;
  /** 测试用：卡住多久算卡住、多久叫下一个地址、块多大、没下完的块存哪。 */ stallMs?: number; hedgeMs?: number; slowMs?: number; blockBytes?: number; tickMs?: number; partial?: PartialStore | null }): SoundSources {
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
    const stallMs = o.stallMs ?? STALL_MS, partial = o.partial === undefined ? soundPartials : (o.partial ?? undefined);
    let pct = -1, note = "";
    const onProgress = (d: number) => { report(d); const p = Math.min(100, Math.round((d / e.bytes) * 100)); if (p !== pct) { pct = p; o.downloading?.(e, pct, note || undefined); } };
    o.downloading?.(e, 0);
    try {
      let all = bases(), lastFolder = "";
      if (resourcesInFolder()) {   // 备用版（文件夹）：同站点那一份 = 文件夹里的老实脚本，先试；网上的地址照下面一起下
        try { return await verified(await getBytes(`pwa-sounds/${e.file}`, { onProgress })); }
        catch (err) { lastFolder = `${all[0]}：${(err as Error).message}`; all = all.slice(1); }
      }
      let out: Uint8Array;
      try {
        out = await downloadMulti({ bases: all, file: e.file, bytes: e.bytes, key: e.sha256, onProgress, partial, stallMs,
          hedgeMs: o.hedgeMs, slowMs: o.slowMs, blockBytes: o.blockBytes, tickMs: o.tickMs,
          onStatus: (line) => { note = line; o.downloading?.(e, Math.max(0, pct), line || undefined); } });
      } catch (err) {
        throw new Error(_t("「{name}」拿不到（试过 {p}）。最后一次：{last}。可以在设置里换音源库来源，或从本机 .sf2 文件选。", { name: e.name, p: bases().join("、"), last: [lastFolder, (err as Error).message].filter(Boolean).join("；") }));
      }
      try { return await verified(out); }
      catch (err) { await partial?.clear(e.sha256).catch(() => {}); throw err; }   // 核不上 = 存着的块一起作废，下次从头下
    } finally { o.downloading?.(e, null); }
    async function verified(out: Uint8Array): Promise<Uint8Array> {
      if (out.length !== e.bytes) throw new Error(_t("大小不对（{o} ≠ {bytes}）", { o: out.length, bytes: e.bytes }));
      const got = await sha256Hex(out);
      if (got !== e.sha256) throw new Error(_t("内容和目录里钉的不一样（sha256 {p}… ≠ {p2}…），没有用它", { p: got.slice(0, 12), p2: e.sha256.slice(0, 12) }));
      await rememberSound(e.sha256, out, true);   // 核过了才留；第一次下载就留在设备上（user「每次加乐器都会重新下一下GS」）
      await partial?.clear(e.sha256).catch(() => {});
      return out;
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
