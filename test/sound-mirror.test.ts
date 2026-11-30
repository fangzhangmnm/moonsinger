// 音源镜像的切片约定（fetchFromMirror）：整文件拿不到就拼 .part-NNN。created 2026-11-28 by Claude Opus 5.5
//   起因 = 腾讯云 EdgeOne 镜像单文件有上限，32 MB 的 GS 在那边切成两片（pwa-sounds README）。假的 fetch，不上网。
import { describe, it, eq, assert } from "./runner.mjs";
import { fetchFromMirror } from "../src/sources/sounds.ts";

const MiB24 = 24 * 1024 * 1024;
function withFetch(files: Record<string, Uint8Array>, run: (seen: string[]) => Promise<void>) {
  const real = globalThis.fetch, seen: string[] = [];
  globalThis.fetch = (async (u: string) => { seen.push(String(u)); const b = files[String(u)]; return b ? new Response(b) : new Response("nope", { status: 404 }); }) as typeof fetch;
  return run(seen).finally(() => { globalThis.fetch = real; });
}
const bytes = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i += 4096) b[i] = (i / 4096) & 255; b[n - 1] = 7; return b; };

describe("音源镜像：整文件 / 切片", () => {
  it("有整文件 = 只要整文件", () => withFetch({ "https://m/a.sf2": bytes(100) }, async (seen) => {
    eq((await fetchFromMirror("https://m", "a.sf2", 100, () => {})).length, 100); eq(seen.join(" "), ["https://m/a.sf2"].join(" "));
  }));
  it("整文件 404 + 超过 24 MiB = 按序拼 .part-000、.part-001，字节和原文件一样", async () => {
    const whole = bytes(MiB24 + 1234);
    await withFetch({ "https://m/g.sf2.part-000": whole.slice(0, MiB24), "https://m/g.sf2.part-001": whole.slice(MiB24) }, async (seen) => {
      const got = await fetchFromMirror("https://m", "g.sf2", whole.length, () => {});
      assert(got.every((v, i) => v === whole[i]), "拼出来的字节不一样");
      eq(seen.join(" "), ["https://m/g.sf2", "https://m/g.sf2.part-000", "https://m/g.sf2.part-001"].join(" "));
    });
  });
  it("小文件整文件拿不到 = 报错，不去找切片", () => withFetch({}, async (seen) => {
    let err = ""; try { await fetchFromMirror("https://m", "a.sf2", 100, () => {}); } catch (e) { err = (e as Error).message; }
    assert(err.includes("404"), err); eq(seen.length, 1);
  }));
  it("切片长度不对 = 报错（不拿残缺的字节）", async () => {
    const whole = bytes(MiB24 + 10);
    await withFetch({ "https://m/g.sf2.part-000": whole.slice(0, MiB24 - 1), "https://m/g.sf2.part-001": whole.slice(MiB24) }, async () => {
      let threw = false; try { await fetchFromMirror("https://m", "g.sf2", whole.length, () => {}); } catch { threw = true; }
      assert(threw, "该报错");
    });
  });
});

// v0.18.4（user 11-30：第一次挑乐器下 32 MB 时「每点一次都会再发一次下载请求」「长时间没有进展就换下一个下载地址，并显示提示」）
import { StallError } from "../src/resources.ts";
const hang = (signal?: AbortSignal | null) => new Promise<Response>((_, fail) => { signal?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))); });
async function sha(b: Uint8Array): Promise<string> { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join(""); }
async function withEnv(fetcher: (u: string, init?: RequestInit) => Promise<Response>, run: () => Promise<void>) {
  const g = globalThis as unknown as { location?: unknown; fetch: unknown }, keep = { location: g.location, fetch: g.fetch };
  g.location = { href: "http://127.0.0.1/", origin: "http://127.0.0.1" }; g.fetch = fetcher;
  try { await run(); } finally { g.location = keep.location; g.fetch = keep.fetch; }
}
describe("音源库下载：去重 / 卡住换地址", () => {
  it("镜像上卡住（一直没字节）= StallError，不再去试切片", async () => {
    const seen: string[] = [], real = globalThis.fetch;
    globalThis.fetch = ((u: string, init?: RequestInit) => { seen.push(String(u)); return hang(init?.signal); }) as typeof fetch;
    try {
      let err: unknown = null; try { await fetchFromMirror("https://m", "g.sf2", MiB24 + 10, () => {}, 30); } catch (e) { err = e; }
      assert(err instanceof StallError, String(err)); eq(seen.length, 1);
    } finally { globalThis.fetch = real; }
  });
  it("同一个文件同时点两次 = 只发一次请求，两边都拿到、都看到进度", async () => {
    const data = bytes(5000), e = { id: "t1", name: "T", file: "t1.sf2", bytes: data.length, sha256: await sha(data) } as never;
    let calls = 0;
    await withEnv(async (u) => { calls++; await new Promise((r) => setTimeout(r, 20)); return String(u).endsWith("t1.sf2") ? new Response(data) : new Response("no", { status: 404 }); }, async () => {
      const { createSoundSources } = await import("../src/sources/sounds.ts");
      const src = createSoundSources({ progress: () => {}, roleLabel: () => "x" });
      const pa: number[] = [], pb: number[] = [];
      const [a, b] = await Promise.all([src.fetchSound(e, (d) => pa.push(d)), src.fetchSound(e, (d) => pb.push(d))]);
      eq(calls, 1, "只下一份"); eq(a.length, data.length); assert(a === b, "共用同一份"); assert(pa.length > 0 && pb.length > 0, "两边都有进度");
    });
  });
  it("第一个地址卡住 = 换下一个地址下完，并说一句为什么", async () => {
    const data = bytes(3000), e = { id: "t2", name: "T", file: "t2.sf2", bytes: data.length, sha256: await sha(data) } as never;
    const notes: string[] = [], seen: string[] = [];
    await withEnv((u, init) => { seen.push(String(u)); return seen.length === 1 ? hang(init?.signal) : Promise.resolve(new Response(data)); }, async () => {
      const { createSoundSources } = await import("../src/sources/sounds.ts");
      const src = createSoundSources({ progress: () => {}, roleLabel: () => "x", stallMs: 30, downloading: (_e, _p, note) => { if (note) notes.push(note); } });
      const got = await src.fetchSound(e, () => {});
      eq(got.length, data.length); eq(seen.length, 2, "试了两个地址"); eq(notes.length, 1, "换地址时说了一句"); assert(/换成/.test(notes[0]!), notes[0]);
    });
  });
});
