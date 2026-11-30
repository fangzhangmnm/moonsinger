// 六线谱 / 四线谱（v0.18.0）：谱号 TAB6 / TAB4——定弦、一个音落在哪根弦第几品、谱号「自动」按乐器挑、文件往返、排出来的行。created 2026-11-29 by Claude Fable 5.2
// user 2026-11-29「moonsinger 支持一下六线谱 作为五线谱模式的一个谱号模式，然后支持的乐器默认自动换」「四和六是谱号，类似高音低音谱号」。
import { describe, it, eq, assert } from "./runner.mjs";
import { initState, setClefChoice, tr, TPQ, CLEFS, PITCH_CLEFS, type Token, type EditorState, type Song } from "../src/score/song.ts";
import { fretsFor, TAB_STRINGS } from "../src/score/tab.ts";
import { resolveSongLooks, autoClef } from "../src/score/clef.ts";
import { trackLookOf, clefChoiceOf } from "../src/look/index.ts";
import { clefXml, clefOfXml, tabDetailsXml } from "../src/format/musicxml.ts";
import { saveMxl, openBytes, emptyExtras } from "../src/format/project.ts";
import { engrave } from "../src/render/engrave.ts";
import { createTextMeasure } from "../src/render/text/index.ts";
import { midiOf, type Pitch } from "../src/score/pitch.ts";

const P = (step: Pitch["step"], octave: number, alter = 0): Pitch => ({ step, alter, octave });
let nid = 9000;
const n = (p: Pitch, chord?: Pitch[]): Token => ({ kind: "note", id: nid++, pitch: p, dur: TPQ, lyric: null, ...(chord ? { chord } : {}) });
const head = () => tr(initState()).slice(0, 3);
const stOf = (toks: Token[]): EditorState => { const st = initState(); return { ...st, caret: toks.length, song: { ...st.song, papers: st.song.papers.map((p) => ({ ...p, tracks: { ...p.tracks, [st.at.part]: toks } })) } }; };
const G = TAB_STRINGS.TAB6, B = TAB_STRINGS.TAB4;
const show = (ms: number[], strings: readonly number[]) => fretsFor(ms, strings).map((f) => (f ? `${f.string}:${f.fret}` : "-")).join(" ");

describe("六线谱 / 四线谱：一个音落在哪根弦第几品", () => {
  it("定弦：六线 = E2 A2 D3 G3 B3 E4（最上面那条线 = 最高的弦），四线 = E1 A1 D2 G2", () => {
    eq(G.join(","), "64,59,55,50,45,40"); eq(B.join(","), "43,38,33,28");
  });
  it("单个音：品位最小的那根弦（空弦 = 0）；比最低的空弦还低 / 太高 = 弹不了", () => {
    eq(show([64], G), "0:0"); eq(show([59], G), "1:0"); eq(show([40], G), "5:0"); eq(show([60], G), "1:1"); eq(show([69], G), "0:5");
    eq(show([39], G), "-"); eq(show([64 + 25], G), "-"); eq(show([28], B), "3:0"); eq(show([27], B), "-");
  });
  it("和弦：一根弦一个音、音高的在上面的弦；开放 C 和弦 = 3 2 0 1 0（五弦到一弦）；E 和弦六根弦全用上", () => {
    eq(show([48, 52, 55, 60, 64], G), "4:3 3:2 2:0 1:1 0:0");
    eq(show([40, 47, 52, 56, 59, 64], G), "5:0 4:2 3:2 2:1 1:0 0:0");
    eq(show([64, 40], G), "0:0 5:0");   // 进来的先后随意，出去一一对上
  });
  it("凑不齐（音比弦多 / 两个音只能在同一根弦上）：能放几个放几个，剩下的落空", () => {
    eq(fretsFor([40, 41], G).filter(Boolean).length, 1);
    eq(fretsFor([40, 45, 50, 55, 59, 64, 67], G).filter(Boolean).length, 6);
  });
});

describe("六线谱 / 四线谱是谱号", () => {
  it("在谱号表里，自动按音高挑的时候不看它们", () => {
    assert(CLEFS.includes("TAB6") && CLEFS.includes("TAB4")); assert(!PITCH_CLEFS.includes("TAB6") && !PITCH_CLEFS.includes("TAB4"));
    for (const pos of [[10, 11, 12], [20, 21, 22], [30, 34, 38], [45, 46, 47]]) assert(PITCH_CLEFS.includes(autoClef(pos)));
  });
  it("谱头面板选六线谱 = 纸头一个谱号记号；整段一行、不自动八度线；再选自动 = 回到按音高挑", () => {
    const st0 = stOf([...head(), n(P("E", 2)), n(P("A", 2)), n(P("E", 4))]), paper = st0.song.papers[0]!.id, part = st0.at.part;
    const st1 = setClefChoice(st0, paper, part, "TAB6");
    eq(clefChoiceOf(st1.song.papers[0]!, part), "TAB6");
    const l = resolveSongLooks(st1.song, trackLookOf(st1.song)).get(paper)!.get(part)!;
    eq(`${l.clef} ${l.staves} ${l.autoOtt} ${l.grand}`, "TAB6 1 false null");
    const st2 = setClefChoice(st1, paper, part, "auto");
    assert(resolveSongLooks(st2.song, trackLookOf(st2.song)).get(paper)!.get(part)!.clef !== "TAB6");
  });
  it("谱号「自动」+ 台上是吉他 / 贝斯类（调用方交进来）= 六线谱 / 四线谱；手选了别的谱号 = 照手选的", () => {
    const st0 = stOf([...head(), n(P("E", 2)), n(P("A", 2))]), paper = st0.song.papers[0]!.id, part = st0.at.part;
    const at = (song: Song, fr?: "TAB6" | "TAB4") => resolveSongLooks(song, trackLookOf(song), undefined, fr ? new Map([[part, fr]]) : undefined).get(paper)!.get(part)!.clef;
    eq(at(st0.song, "TAB6"), "TAB6"); eq(at(st0.song, "TAB4"), "TAB4"); assert(at(st0.song) !== "TAB6");
    eq(at(setClefChoice(st0, paper, part, "F").song, "TAB6"), "F");
  });
});

describe("六线谱 / 四线谱：文件", () => {
  it("写成 MusicXML 原生的 TAB 谱号 + 线数和每根空弦；读回来按线数认", () => {
    assert(clefXml("TAB6").includes("<sign>TAB</sign>")); assert(tabDetailsXml("TAB6").includes("<staff-lines>6</staff-lines>")); assert(tabDetailsXml("TAB4").includes("<staff-lines>4</staff-lines>"));
    assert(tabDetailsXml("TAB6").includes('<staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>2</tuning-octave>'));   // line 1 = 最下面那条 = 最低的弦
    eq(tabDetailsXml("G"), "");
    eq(clefOfXml("TAB", undefined, 6), "TAB6"); eq(clefOfXml("TAB", undefined, 4), "TAB4"); eq(clefOfXml("TAB", undefined), "TAB6");
  });
  for (const clef of ["TAB6", "TAB4"] as const) it(`存了再开：${clef} 还在，音高一个不变`, () => {
    const notes = [n(P("E", 2)), n(P("A", 2)), n(P("C", 4), [P("G", 3), P("E", 3)])];
    const st0 = stOf([...head(), ...notes]), paper = st0.song.papers[0]!.id, part = st0.at.part, st = setClefChoice(st0, paper, part, clef);
    const o = openBytes("t.mxl", saveMxl({ song: st.song, extras: emptyExtras(), app: "t", date: "2026-11-29T00:00:00.000Z" }));
    eq(clefChoiceOf(o.song.papers[0]!, o.song.parts[0]!.id), clef);
    const ms = (toks: Token[]) => toks.flatMap((t) => (t.kind === "note" && t.pitch ? [[t.pitch, ...(t.chord ?? [])].map((p) => midiOf(p as Pitch)).join("+")] : [])).join(" ");
    eq(ms(o.song.papers[0]!.tracks[o.song.parts[0]!.id]!), ms(notes));
  });
});

describe("六线谱 / 四线谱：排出来的行", () => {
  const lay = (st: EditorState, fretted?: "TAB6" | "TAB4") => engrave(st.song, { width: 900, sp: 10, at: st.at, parts: st.song.parts.map((p, k) => ({ id: p.id, name: "x", first: k === 0, ...(fretted ? { fretted } : {}) })), locale: "zh", measure: createTextMeasure((s) => s.length * 10) });
  it("手选六线谱：行的种类 tab6、六条线、数字 = 品位；四线谱 = tab4、四条线", () => {
    const st0 = stOf([...head(), n(P("E", 2)), n(P("C", 3)), n(P("E", 4))]), paper = st0.song.papers[0]!.id, part = st0.at.part;
    const L6 = lay(setClefChoice(st0, paper, part, "TAB6"));
    eq(L6.systems[0]!.kind, "tab6"); eq(L6.prims.filter((p) => p.t === "line" && p.cls === "staff").length, 6);
    eq(L6.prims.filter((p) => p.t === "text" && (p.cls ?? "").includes("tab-fret")).map((p) => (p as { s: string }).s).join(" "), "0 3 0");
    const L4 = lay(setClefChoice(st0, paper, part, "TAB4"));
    eq(L4.systems[0]!.kind, "tab4"); eq(L4.prims.filter((p) => p.t === "line" && p.cls === "staff").length, 4);
  });
  it("自动 + 吉他类 = 六线谱的行；没交进来 = 五线谱的行；弹不了的音 = 灰的「?」", () => {
    const st = stOf([...head(), n(P("E", 2)), n(P("C", 2))]);
    eq(lay(st, "TAB6").systems[0]!.kind, "tab6"); eq(lay(st).systems[0]!.kind, "staff");
    const q = lay(st, "TAB6").prims.filter((p) => p.t === "text" && (p.cls ?? "").includes("tab-fret")) as { s: string; cls: string }[];
    eq(q.map((p) => p.s).join(" "), "0 ?"); assert(q[1]!.cls.includes("art-mute"));
  });
});
