// 音源库下载：几个地址一起往同一份里填（multi-download.ts，v0.18.5）+ 切片约定 + 去重。假的 fetch，不上网。
// created 2026-11-28 by Claude Opus 5.5（切片约定）；v0.18.5 改写 2026-11-30 by Claude Opus 5.5（user 11-30「第一个墙里卡，后两个反而永远转」→「一个卡了一段时间第二个同时下」→「既然下载到的都是一样的，为什么不只记一个？」）。
import { describe, it, eq, assert } from "./runner.mjs";
import { downloadMulti, PART_BYTES, type PartialStore } from "../src/sources/multi-download.ts";

const bytes = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 7 + (i >> 9)) & 255; return b; };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const abortable = (signal: AbortSignal | null | undefined) => new Promise<never>((_, fail) => { signal?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))); });

interface Host { files: Record<string, Uint8Array>; delay?: number; ignoreRange?: boolean; blockRange?: boolean; hang?: boolean }
/** 假的几台主机：认 Range（回 206 那一段）；ignoreRange = 回 200 整份；blockRange = 带 Range 就像跨站被拦（TypeError）；hang = 一直不回。 */
function withHosts(hosts: Record<string, Host>, run: (log: { url: string; range: string | null }[]) => Promise<void>) {
  const real = globalThis.fetch, log: { url: string; range: string | null }[] = [];
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    const url = String(u), range = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
    log.push({ url, range });
    const h = Object.entries(hosts).find(([base]) => url.startsWith(base))?.[1];
    if (!h) return new Response("no", { status: 404 });
    if (h.hang) return abortable(init?.signal);
    if (h.blockRange && range) throw new TypeError("Failed to fetch");
    if (h.delay) await Promise.race([sleep(h.delay), abortable(init?.signal)]);
    const b = h.files[url.slice(Object.keys(hosts).find((base) => url.startsWith(base))!.length)];
    if (!b) return new Response("no", { status: 404 });
    if (range && !h.ignoreRange) { const [a, z] = range.slice(6).split("-").map(Number); return new Response(b.slice(a!, z! + 1), { status: 206 }); }
    return new Response(b);
  }) as typeof fetch;
  return run(log).finally(() => { globalThis.fetch = real; });
}
const memPartial = (): PartialStore & { m: Map<string, Map<number, Uint8Array>> } => {
  const m = new Map<string, Map<number, Uint8Array>>();
  return { m, load: async (k) => new Map(m.get(k) ?? []), save: async (k, i, b) => { if (!m.has(k)) m.set(k, new Map()); m.get(k)!.set(i, b); }, clear: async (k) => { m.delete(k); } };
};
const base = { file: "g.sf2", key: "k", onProgress: () => {}, stallMs: 400, hedgeMs: 30, slowMs: 0, tickMs: 10, blockBytes: 1000 };

describe("音源下载：一份文件，几个地址一起填", () => {
  it("一个地址认 Range = 分块下完，字节一样", async () => {
    const data = bytes(4500);
    await withHosts({ "https://a/": { files: { "g.sf2": data } } }, async (log) => {
      const got = await downloadMulti({ ...base, bases: ["https://a"], bytes: data.length });
      assert(same(got, data), "字节不一样"); eq(log.length, 5, "5 块"); assert(log.every((l) => l.range), "都是 Range");
    });
  });
  it("慢的 + 快的 = 快的领得多，字节一样", async () => {
    const data = bytes(20_000);
    await withHosts({ "https://slow/": { files: { "g.sf2": data }, delay: 80 }, "https://fast/": { files: { "g.sf2": data }, delay: 2 } }, async (log) => {
      const got = await downloadMulti({ ...base, bases: ["https://slow", "https://fast"], bytes: data.length });
      assert(same(got, data), "字节不一样");
      const fast = log.filter((l) => l.url.startsWith("https://fast")).length, slow = log.filter((l) => l.url.startsWith("https://slow")).length;
      assert(fast > slow, `快的 ${fast} 块、慢的 ${slow} 块`);
    });
  });
  it("够快就不叫第二个地址", async () => {
    const data = bytes(3000);
    await withHosts({ "https://a/": { files: { "g.sf2": data } }, "https://b/": { files: { "g.sf2": data } } }, async (log) => {
      await downloadMulti({ ...base, bases: ["https://a", "https://b"], bytes: data.length, slowMs: 60_000 });
      eq(log.filter((l) => l.url.startsWith("https://b")).length, 0, "没用 b");
    });
  });
  it("第一个地址一直不回 = 丢掉、换下一个，状态里说一句", async () => {
    const data = bytes(3000), lines: string[] = [];
    await withHosts({ "https://dead/": { files: {}, hang: true }, "https://ok/": { files: { "g.sf2": data } } }, async () => {
      const got = await downloadMulti({ ...base, bases: ["https://dead", "https://ok"], bytes: data.length, stallMs: 60, hedgeMs: 5000, onStatus: (l) => lines.push(l) });
      assert(same(got, data), "字节不一样"); assert(lines.some((l) => /换成 ok/.test(l)), lines.join(" | "));
    });
  });
  it("不认 Range（回 200 整份）= 从头顺着下", async () => {
    const data = bytes(3500);
    await withHosts({ "https://a/": { files: { "g.sf2": data }, ignoreRange: true } }, async () => {
      assert(same(await downloadMulti({ ...base, bases: ["https://a"], bytes: data.length }), data), "字节不一样");
    });
  });
  it("带 Range 被拦（像跨站预检被拒）= 退回整份顺着下", async () => {
    const data = bytes(3500);
    await withHosts({ "https://a/": { files: { "g.sf2": data }, blockRange: true } }, async (log) => {
      assert(same(await downloadMulti({ ...base, bases: ["https://a"], bytes: data.length }), data), "字节不一样");
      assert(log.some((l) => !l.range), "有一次不带 Range");
    });
  });
  it("整份 404 + 超过一片 = 按 .part-NNN 分块要，块不跨片", async () => {
    const data = bytes(PART_BYTES + 3000);
    await withHosts({ "https://m/": { files: { "g.sf2.part-000": data.slice(0, PART_BYTES), "g.sf2.part-001": data.slice(PART_BYTES) } } }, async (log) => {
      const got = await downloadMulti({ ...base, bases: ["https://m"], bytes: data.length, blockBytes: 4 << 20 });
      assert(same(got, data), "字节不一样");
      assert(log.some((l) => l.url.endsWith(".part-001") && l.range === "bytes=0-2999"), "第二片从头要");
    });
  });
  it("存着的块 = 只补缺的；每下完一块都存", async () => {
    const data = bytes(5000), partial = memPartial();
    partial.m.set("k", new Map([[0, data.slice(0, 1000)], [2, data.slice(2000, 3000)]]));
    await withHosts({ "https://a/": { files: { "g.sf2": data } } }, async (log) => {
      const got = await downloadMulti({ ...base, bases: ["https://a"], bytes: data.length, partial });
      assert(same(got, data), "字节不一样"); eq(log.length, 3, "只下 3 块"); eq(partial.m.get("k")!.size, 5, "5 块都存了");
    });
  });
  it("所有地址都不行 = 报错，说每个地址的原因", async () => {
    await withHosts({}, async () => {
      let err = ""; try { await downloadMulti({ ...base, bases: ["https://x", "https://y"], bytes: 100 }); } catch (e) { err = (e as Error).message; }
      assert(/https:\/\/x.*404/.test(err) && /https:\/\/y.*404/.test(err), err);
    });
  });
});

// 去重（v0.18.4）：同一个文件同时点几次只下一份；核不上 = 存着的块作废
async function sha(b: Uint8Array): Promise<string> { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function withEnv(fetcher: (u: string, init?: RequestInit) => Promise<Response>, run: () => Promise<void>) {
  const g = globalThis as unknown as { location?: unknown; fetch: unknown }, keep = { location: g.location, fetch: g.fetch };
  g.location = { href: "http://127.0.0.1/", origin: "http://127.0.0.1" }; g.fetch = fetcher;
  try { await run(); } finally { g.location = keep.location; g.fetch = keep.fetch; }
}
describe("音源库下载：去重 / 核对", () => {
  it("同一个文件同时点两次 = 只下一份，两边都拿到、都看到进度", async () => {
    const data = bytes(5000), e = { id: "t1", name: "T", file: "t1.sf2", bytes: data.length, sha256: await sha(data) } as never;
    let calls = 0;
    await withEnv(async (u, init) => {
      if (!String(u).endsWith("t1.sf2")) return new Response("no", { status: 404 });
      calls++; await sleep(20);
      const r = (init?.headers as Record<string, string> | undefined)?.Range;
      if (!r) return new Response(data);
      const [a, z] = r.slice(6).split("-").map(Number); return new Response(data.slice(a!, z! + 1), { status: 206 });
    }, async () => {
      const { createSoundSources } = await import("../src/sources/sounds.ts");
      const src = createSoundSources({ progress: () => {}, roleLabel: () => "x", partial: null });
      const pa: number[] = [], pb: number[] = [];
      const [a, b] = await Promise.all([src.fetchSound(e, (d) => pa.push(d)), src.fetchSound(e, (d) => pb.push(d))]);
      eq(calls, 1, "只下一份"); eq(a.length, data.length); assert(a === b, "共用同一份"); assert(pa.length > 0 && pb.length > 0, "两边都有进度");
    });
  });
  it("核不上 = 报错、存着的块清掉", async () => {
    const data = bytes(3000), e = { id: "t3", name: "T", file: "t3.sf2", bytes: data.length, sha256: "0".repeat(64) } as never;
    const partial = memPartial();
    await withEnv(async (u) => String(u).endsWith("t3.sf2") ? new Response(data) : new Response("no", { status: 404 }), async () => {
      const { createSoundSources } = await import("../src/sources/sounds.ts");
      const src = createSoundSources({ progress: () => {}, roleLabel: () => "x", partial, blockBytes: 1000, tickMs: 10 });
      let err = ""; try { await src.fetchSound(e, () => {}); } catch (x) { err = (x as Error).message; }
      assert(/sha256/.test(err), err); eq(partial.m.size, 0, "块清掉了");
    });
  });
});
