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
