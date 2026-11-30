// multi-download.ts —— 一个文件、几个地址一起往同一份里填（v0.18.5）。created 2026-11-30 by Claude Opus 5.5
//   起因（user 11-30）：「我们第一个墙里卡，后两个反而永远转」→「能不能一个卡了一段时间第二个同时下？…比如我在美国的话第一个也比较慢，但是这时候能走git就很好」
//     →「下载缓存idb接着不就得了，或者既然下载到的都是一样的，为什么不只记一个？」
//   做法：
//   · 内存里只有一份（bytes 字节）+ 一张「哪几块到了」的表；文件按 BLOCK_BYTES 分块，每个地址领没下的块、用 Range 只要那一段。
//     快的地址自然领得多；收尾时最后几块被慢的压着，快的也去下同一块，谁先到用谁。
//   · 先只用第一个地址；过 hedgeMs 估一下（剩下的字节 ÷ 最近的速度）还要超过 slowMs，才叫下一个地址一起来；同时最多 maxActive 个。
//     已经满了还是慢、后面还有没试过的地址 = 把最慢的那个换下来（换下来的留着备用，别的都断了再叫回来）。
//   · 一个地址 stallMs 一个字节都没来 / 报错 = 这次不用它，马上补一个上来。
//   · 地址不认 Range（回 200 整份）或浏览器不让发（跨站被拦）= 这个地址退回「从头顺着下」，顺着下到的字节一样填进这一份。
//   · 下完的块交给 partial 存着（设备上），刷新 / 断网回来只补缺的块。整份核 sha256 是调用方的事（核不上调用方清掉 partial）。
//   · 镜像的切片约定照旧（pwa-sounds README：超过 PART_BYTES 的文件在有单文件上限的镜像上切成 <文件>.part-NNN）：整份 404 = 按切片要；块不跨片（PART_BYTES 是 BLOCK_BYTES 的整数倍）。
import { _t } from "../i18n/index.ts";
import { StallError } from "../resources.ts";

export const BLOCK_BYTES = 1 << 20;
export const PART_BYTES = 24 * 1024 * 1024;

/** 没下完的块存在哪（设备上；key = 文件的 sha256）。 */
export interface PartialStore {
  load(key: string, blocks: number): Promise<Map<number, Uint8Array>>;
  save(key: string, i: number, b: Uint8Array): Promise<void>;
  clear(key: string): Promise<void>;
}
export interface MultiOpts {
  bases: string[]; file: string; bytes: number; key: string;
  onProgress(done: number): void;
  /** 现在在用哪几个地址、各自多快，以及最近一件事（叫了谁来帮、换掉了谁）。 */
  onStatus?(line: string): void;
  partial?: PartialStore;
  /** 一个地址这么久一个字节都没来 = 这次不用它。 */ stallMs: number;
  /** 一个地址上来之后过多久估一次要不要再叫一个。 */ hedgeMs?: number;
  /** 估计还要超过这么久 = 叫下一个地址来帮。 */ slowMs?: number;
  maxActive?: number; blockBytes?: number; tickMs?: number;
}

const hostOf = (u: string): string => { try { return new URL(u).host; } catch { return u; } };
const speed = (bps: number): string => bps >= 1 << 20 ? `${(bps / (1 << 20)).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
const pad3 = (i: number) => String(i).padStart(3, "0");

type State = "idle" | "active" | "standby" | "dead";
interface Worker {
  base: string; state: State;
  layout: "whole" | "parts" | null;   // 整份放着，还是切片放着
  mode: "range" | "stream" | null;    // 能按块要，还是只能从头顺着下
  started: number; samples: { t: number; n: number }[]; lastErr: string;
  reqs: Set<Req>;
}
interface Req { ac: AbortController; why: "" | "stall" | "lost" | "stop"; block: number }

export function downloadMulti(o: MultiOpts): Promise<Uint8Array> {
  const B = o.blockBytes ?? BLOCK_BYTES, hedgeMs = o.hedgeMs ?? 8000, slowMs = o.slowMs ?? 60_000, maxActive = o.maxActive ?? 2, tickMs = o.tickMs ?? 1000;
  const n = Math.ceil(o.bytes / B), buf = new Uint8Array(o.bytes), have = new Uint8Array(n), got = new Float64Array(n);
  const owners = new Map<number, Set<Req>>();
  const workers: Worker[] = o.bases.map((base) => ({ base, state: "idle", layout: null, mode: null, started: 0, samples: [], lastErr: "", reqs: new Set() }));
  const blockEnd = (i: number) => Math.min(o.bytes, (i + 1) * B);
  let finished = false, lastStart = 0, event = "", timer: ReturnType<typeof setInterval> | null = null;
  let resolve!: (b: Uint8Array) => void, reject!: (e: Error) => void;
  const done = new Promise<Uint8Array>((ok, fail) => { resolve = ok; reject = fail; });

  const progress = () => { let d = 0; for (let i = 0; i < n; i++) d += have[i] ? blockEnd(i) - i * B : got[i]!; o.onProgress(d); };
  const rate = (w: Worker, now = Date.now()) => {
    while (w.samples.length && w.samples[0]!.t < now - hedgeMs) w.samples.shift();
    let s = 0; for (const x of w.samples) s += x.n;
    return s / (Math.max(1, Math.min(hedgeMs, now - w.started)) / 1000);
  };
  const status = () => {
    const act = workers.filter((w) => w.state === "active").map((w) => `${hostOf(w.base)} ${speed(rate(w))}`).join("、");
    o.onStatus?.((event ? event + "；" : "") + (act ? _t("正在从 {list} 下", { list: act }) : ""));
  };
  const finish = (err?: Error) => {
    if (finished) return; finished = true;
    if (timer !== null) clearInterval(timer);
    for (const w of workers) for (const r of w.reqs) { r.why = "stop"; r.ac.abort(); }
    if (err) reject(err); else resolve(buf);
  };
  const commit = (i: number, bytes: Uint8Array | null) => {   // bytes = null：已经直接写进 buf 了（顺着下的那一路）
    if (have[i]) return;
    if (bytes) buf.set(bytes, i * B);
    have[i] = 1;
    for (const r of owners.get(i) ?? []) { r.why = "lost"; r.ac.abort(); }   // 别人也在下这块 = 不用了
    owners.delete(i);
    void o.partial?.save(o.key, i, buf.slice(i * B, blockEnd(i))).catch(() => { /* 存不下 = 只是不能接着下 */ });
    progress();
    if (have.every((x) => x)) finish();
  };
  const pick = (w: Worker): number => {
    for (let i = 0; i < n; i++) if (!have[i] && !(owners.get(i)?.size)) return i;
    let best = -1, bestN = Infinity;   // 收尾：去帮别人手上的块（自己没在下的）
    for (let i = 0; i < n; i++) {
      const os = owners.get(i); if (have[i] || !os) continue;
      if ([...os].some((r) => w.reqs.has(r))) continue;
      if (os.size < bestN) { best = i; bestN = os.size; }
    }
    return best;
  };
  /** 发一个请求：stallMs 没有字节 = abort（why = stall）。 */
  async function request(w: Worker, url: string, block: number, range: [number, number] | null, onChunk: (c: Uint8Array) => void): Promise<"ok" | "ignored-range" | Response> {
    const r: Req = { ac: new AbortController(), why: "", block };
    w.reqs.add(r); if (block >= 0) { const s = owners.get(block) ?? new Set(); s.add(r); owners.set(block, s); }
    let t: ReturnType<typeof setTimeout> | null = null;
    const poke = () => { if (t !== null) clearTimeout(t); t = setTimeout(() => { r.why = "stall"; r.ac.abort(); }, o.stallMs); };
    poke();
    try {
      const res = await fetch(url, { signal: r.ac.signal, ...(range ? { headers: { Range: `bytes=${range[0]}-${range[1] - 1}` } } : {}) });
      poke();
      if (!res.ok) return res;
      if (range && res.status !== 206) { r.ac.abort(); return "ignored-range"; }   // 不认 Range（回了整份）= 改成从头顺着下
      const rd = res.body?.getReader();
      if (!rd) onChunk(new Uint8Array(await res.arrayBuffer()));
      else for (;;) { const { done: end, value } = await rd.read(); if (end) break; poke(); w.samples.push({ t: Date.now(), n: value.length }); onChunk(value); }
      return "ok";
    } catch (e) {
      if (r.why === "stall") throw new StallError(o.stallMs);
      throw e;
    } finally {
      if (t !== null) clearTimeout(t);
      w.reqs.delete(r); if (block >= 0) { owners.get(block)?.delete(r); if (!owners.get(block)?.size) owners.delete(block); }
    }
  }
  const wasCancelled = (w: Worker) => finished || w.state !== "active";
  /** 按块要一块。返回 false = 这个地址不认 Range、要改成顺着下。 */
  async function fetchBlock(w: Worker, i: number): Promise<boolean> {
    const a = i * B, b = blockEnd(i);
    for (;;) {
      const parts = w.layout === "parts";
      const p = Math.floor(a / PART_BYTES), url = parts ? `${w.base}/${o.file}.part-${pad3(p)}` : `${w.base}/${o.file}`;
      const range: [number, number] = parts ? [a - p * PART_BYTES, b - p * PART_BYTES] : [a, b];
      const tmp = new Uint8Array(b - a); let at = 0;
      const res = await request(w, url, i, range, (c) => { if (at + c.length > tmp.length) throw new Error(_t("比目录里说的大")); tmp.set(c, at); at += c.length; got[i] = Math.max(got[i]!, at); progress(); });
      if (res === "ignored-range") return false;
      if (res instanceof Response) {
        if (res.status === 404 && w.layout === null && o.bytes > PART_BYTES) { w.layout = "parts"; continue; }
        throw new Error(`HTTP ${res.status}`);
      }
      if (at !== tmp.length) throw new Error(_t("大小不对（{o} ≠ {bytes}）", { o: at, bytes: tmp.length }));
      w.layout ??= "whole"; w.mode = "range";
      commit(i, tmp);
      return true;
    }
  }
  /** 从头顺着下（地址不认 Range / 浏览器不让发 Range）：整份一条流；切片的跳过已经齐了的那几片。 */
  async function streamAll(w: Worker): Promise<void> {
    const runFrom = async (url: string, from: number, to: number): Promise<"ok" | Response> => {
      let o2 = from;
      const res = await request(w, url, -1, null, (c) => {
        if (o2 + c.length > to) throw new Error(_t("比目录里说的大"));
        buf.set(c, o2);
        const k0 = Math.floor(o2 / B); o2 += c.length;
        for (let k = k0; k < n && blockEnd(k) <= o2; k++) commit(k, null);   // 越过块的末尾 = 这块齐了（从片头 / 文件头连着下来的）
        if (o2 < to) { const k = Math.floor(o2 / B); got[k] = Math.max(got[k]!, o2 - k * B); progress(); }
        if (finished) throw new Error("done");
      });
      if (res instanceof Response) return res;
      if (o2 !== to) throw new Error(_t("大小不对（{o} ≠ {bytes}）", { o: o2 - from, bytes: to - from }));
      return "ok";
    };
    if (w.layout !== "parts") {
      const r = await runFrom(`${w.base}/${o.file}`, 0, o.bytes);
      if (r === "ok") return;
      if (!(r.status === 404 && o.bytes > PART_BYTES)) throw new Error(`HTTP ${r.status}`);
      w.layout = "parts";
    }
    for (let p = 0; p * PART_BYTES < o.bytes; p++) {
      const from = p * PART_BYTES, to = Math.min(o.bytes, from + PART_BYTES);
      let need = false; for (let k = from / B; k * B < to; k++) if (!have[k]) need = true;
      if (!need) continue;
      const r = await runFrom(`${w.base}/${o.file}.part-${pad3(p)}`, from, to);
      if (r !== "ok") throw new Error(`HTTP ${r.status}`);
      if (finished || wasCancelled(w)) return;
    }
  }
  async function lane(w: Worker, first: boolean): Promise<void> {
    while (!wasCancelled(w)) {
      if (w.mode === "stream") { if (first) await streamAll(w); return; }
      if (!first && w.mode === null) { await new Promise((r) => setTimeout(r, 50)); continue; }   // 第二条道等第一块探明这个地址认不认 Range
      const i = pick(w); if (i < 0) return;
      let ok: boolean;
      try { ok = await fetchBlock(w, i); }
      catch (e) {
        if (wasCancelled(w)) return;
        if ((e as Error).name === "AbortError" && have[i]) continue;   // 这块被别人先下完了（收尾时两个地址抢同一块）
        if (e instanceof TypeError && w.mode === null) ok = false;   // 浏览器不让发 Range（跨站预检被拒）等 = 试试从头顺着下
        else throw e;
      }
      if (!ok) { if (w.mode === "range") throw new Error("range"); w.mode = "stream"; if (!first) return; }
    }
  }
  function start(w: Worker): void {
    w.state = "active"; w.started = lastStart = Date.now(); w.samples = [];
    const lanes = [lane(w, true), lane(w, false)];
    Promise.all(lanes).then(() => {
      if (finished || w.state !== "active") return;
      if (w.mode === "stream" && !have.every((x) => x)) kill(w, new Error(_t("没下完就断了")));   // 顺着下到头还缺 = 当失败
    }, (e) => { if (!finished && w.state === "active") kill(w, e as Error); });
  }
  const stop = (w: Worker, to: State) => { w.state = to; for (const r of w.reqs) { r.why = "stop"; r.ac.abort(); } };
  function next(): Worker | undefined { return workers.find((w) => w.state === "idle") ?? workers.find((w) => w.state === "standby"); }
  function kill(w: Worker, e: Error): void {
    w.lastErr = e.message; stop(w, "dead");
    const nx = workers.filter((x) => x.state === "active").length < maxActive ? next() : undefined;
    event = nx ? _t("{host} {why}，换成 {next}", { host: hostOf(w.base), why: e.message, next: hostOf(nx.base) }) : _t("{host} {why}", { host: hostOf(w.base), why: e.message });
    if (nx) start(nx);
    if (!workers.some((x) => x.state === "active")) {
      finish(new Error(workers.map((x) => `${x.base}：${x.lastErr}`).join("；")));
      return;
    }
    status();
  }
  function tick(): void {
    if (finished) return;
    const now = Date.now(), act = workers.filter((w) => w.state === "active");
    let missing = 0; for (let i = 0; i < n; i++) if (!have[i]) missing += blockEnd(i) - i * B - got[i]!;
    const total = act.reduce((s, w) => s + rate(w, now), 0), eta = total > 0 ? (missing / total) * 1000 : Infinity;
    if (now - lastStart >= hedgeMs && eta > slowMs) {
      const idle = workers.find((w) => w.state === "idle");
      if (act.length < maxActive && (idle ?? workers.find((w) => w.state === "standby"))) {
        const nx = (idle ?? workers.find((w) => w.state === "standby"))!;
        event = _t("{host} 有点慢，同时从 {next} 下", { host: act.map((w) => hostOf(w.base)).join("、"), next: hostOf(nx.base) });
        start(nx);
      } else if (act.length >= maxActive && idle) {
        const slow = act.reduce((a, b) => (rate(a, now) <= rate(b, now) ? a : b));
        event = _t("{host} 太慢（{speed}），换成 {next}", { host: hostOf(slow.base), speed: speed(rate(slow, now)), next: hostOf(idle.base) });
        stop(slow, "standby"); start(idle);
      }
    }
    status();
  }

  void (async () => {
    if (o.partial) {
      try {
        for (const [i, b] of await o.partial.load(o.key, n)) if (i < n && b.length === blockEnd(i) - i * B) { buf.set(b, i * B); have[i] = 1; }
      } catch { /* 读不出 = 从头下 */ }
    }
    if (have.every((x) => x)) { finish(); return; }
    progress();
    if (!workers.length) { finish(new Error(_t("没有可用的下载地址"))); return; }
    start(workers[0]!);
    timer = setInterval(tick, tickMs);
    status();
  })();
  return done;
}
