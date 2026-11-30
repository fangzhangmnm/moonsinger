// musicxml.ts —— 几条声部的 token ↔ MusicXML 4.0（score-partwise）。created 2026-10-07 by Claude Opus 5.5；多声部 2026-10-08 by Claude Fable 5.1
// 数据契约草稿（ai-docs/20261007-data-contract-draft.md）§4 的对照表落地。存法 B（§6¾）：每张纸一份完整的 MusicXML（`.moonsinger/papers/<id>.musicxml`，
//   这张纸上在场的声部都在里面）+ 一份派生压平的 score.musicxml（各声部整首接起来，每张纸起 <print new-page> + 排练记号 = 曲段名）给别的软件看。
// 写：调号 / 拍号 / 速度 / 音符 / 休止 / 连音线 / 歌词（每个音节 xml:lang，持久化第 6 题）/ 人插的小节线；时值 = divisions 1680（= TPQ，几种连音都是整数）。
//   MusicXML 必须分小节：人插的小节线和按拍号自动断的都写成小节，哪些是人插的由调用方记进 .moonsinger/score.json；
//   音跨过自动断开的小节线 → 拆成几段用连音线连着，后面几段的 id 是「n17-2」，读回来时并回一个音（自家文件原样复原）。
//   速度记号只写在第一个声部（速度 = 第一个声部的状态机）；各声部小节数不等时后面补整小节休止（别的软件要各声部小节数一样）。
// 读：自家文件按上面的规矩原样复原（每个声部一串）；别的软件存的尽量读（每个声部第一个 voice；读不了的东西数出来报给人，不静默丢）。
import { _t } from "../i18n/index.ts";
import type { Paper, ReadPaper } from "../score/paper.ts";
import { detectPaper } from "../look/paper.ts";   // 纸的数和认档（第 17 条 17-2 搬进 src/look）
import { TAB_STRINGS } from "../score/tab.ts";
import { NEW_SONG_HEAD, DYNS, withArt, isTabClef, type ClefName, type NavTok, NAV_LABEL, endingLabel, type NavWhat, type Repeat, type Token, type NoteTok, type GrooveTok, type Art, type Dyn, ARTS, ATTACKS, TPQ, WHOLE, DEFAULT_KEY, DEFAULT_TIME, DEFAULT_BPM, headLen, effectivePitch, staffOfTokens, autoStaffs, allPitches, withPitches, rampTarget } from "../score/song.ts";
import { midiOf } from "../score/pitch.ts";
import type { ChordPin, PedalTok, PedalKind } from "../score/song.ts";
import { pinXmlKind, xmlKindToPin } from "../theory/index.ts";
import type { Pitch } from "../score/pitch.ts";
import { MELISMA_MARK, ELISION } from "../score/lyrics.ts";
import { syllableLangs } from "../score/lang.ts";
import { type El, esc, parseXml, kids, kid, childText, text } from "./xml.ts";
import { grooveLabel } from "../score/groove.ts";

export interface PartInfo {
  id: string;               // "P1"
  clef?: ClefName;          // 谱号（没有 = 高音）；八度谱号写 <clef-octave-change>（v0.9.28）
  staves?: 2;               // 大谱表（上高音下低音；每个音带 <staff>）
  name: string;             // 声部名 = 角色名（谱号前面那个）
  instrumentName: string;   // 上场的候选的名字（给别的软件看）
  sound: string;            // MusicXML 官方乐器语义 id（= 角色是什么声部，如 voice.vocals；src/score/roles.ts）；空 = 不写 <instrument-sound>（休息室里没有这个角色，16-6）
  program: number;          // GM 音色号 1–128
  variant?: { library: string; name: string };   // <virtual-instrument>（我们的变体）
  volume?: number;          // 0–100（MusicXML <volume>）
  pan?: number;             // −90…90
}
/** 一条声部：谁 + 一串 token；breaks = 从哪些 token 下标起是新的一页（压平件的纸界：token 下标 → 曲段名，第一个声部写排练记号）。 */
/** langs = 每个 token 唱的时候按哪种语言（和 tokens 一一对应；写每个音节的 xml:lang 用它，第 16 条 16-3：写文件和唱同一条规矩）；不给 = 按逐音节的规矩（lang.ts syllableLangs）。 */
export interface PartXml { info: PartInfo; tokens: Token[]; breaks?: Map<number, string>; langs?: readonly (string | null)[] }
/** padMeasures = 各声部小节数不等时补整小节休止（给别的软件看的压平件要；自家正本不补——读回来会多出休止）。 */
export interface ScoreXml { title?: string; movementTitle?: string; paper: Paper; credits?: string; rights?: string; parts: PartXml[]; padMeasures?: boolean }   // rights = 这首歌自己的许可（<identification><rights>）
export interface WriteMeta { software: string; date: string }
export interface Written { xml: string; manualBars: Record<string, number[]>; unwritten: string[] }

const measureLen = (beats: number, beatType: number) => (beats * WHOLE) / beatType;
const TYPES: [string, number][] = [["whole", WHOLE], ["half", WHOLE / 2], ["quarter", TPQ], ["eighth", TPQ / 2], ["16th", TPQ / 4], ["32nd", TPQ / 8], ["64th", TPQ / 16]];
const TUPLETS: [number, number][] = [[1, 1], [3, 2], [5, 4], [6, 4], [7, 4]];
/** 时值 → 显示用的 type / dot / 连音（只是显示；读的时候只认 duration）。凑不出来 = 不写 type（MusicXML 里它是可选的）。 */
function noteType(dur: number): { type: string; dots: number; tuplet: [number, number] | null } | null {
  for (const [act, norm] of TUPLETS) for (const [type, base] of TYPES) for (let dots = 0; dots <= 2; dots++) {
    if (Math.abs(base * (2 - 1 / 2 ** dots) * (norm / act) - dur) < 0.5) return { type, dots, tuplet: act === 1 ? null : [act, norm] };
  }
  return null;
}
const pitchXml = (p: Pitch) => `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ""}<octave>${p.octave}</octave></pitch>`;

/** 版式 → MusicXML 的行距 / 谱距（tenths，40 = 一个五线谱高）：舒适 / 紧凑；读的时候 staff-distance < 65 = 紧凑。 */
const LAYOUT_TENTHS = { cozy: { system: 110, staff: 80 }, compact: { system: 60, staff: 50 } };
/** 纸 → <defaults>：<scaling> = 五线谱多大（四个线间距 = staffMm mm = 40 tenths；默认 STAFF_MM），<page-layout> = 页宽高 + 四边边距（tenths，按这张纸的谱大小换算）。 */
const tenthsPerMm = (p: Paper) => 40 / p.staffMm;
function defaultsXml(p: Paper): string {
  const t = (mm: number) => +(mm * tenthsPerMm(p)).toFixed(2), m = p.marginMm;
  const compact = p.density === "compact";   // 版式进标准的 system-layout / staff-layout（tenths；紧凑 = 行距 / 谱距收紧）
  return `<defaults><scaling><millimeters>${p.staffMm}</millimeters><tenths>40</tenths></scaling><page-layout><page-height>${t(p.heightMm)}</page-height><page-width>${t(p.widthMm)}</page-width>` +
    `<page-margins type="both"><left-margin>${t(m.l)}</left-margin><right-margin>${t(m.r)}</right-margin><top-margin>${t(m.t)}</top-margin><bottom-margin>${t(m.b)}</bottom-margin></page-margins></page-layout>` +
    `<system-layout><system-distance>${compact ? LAYOUT_TENTHS.compact.system : LAYOUT_TENTHS.cozy.system}</system-distance></system-layout><staff-layout><staff-distance>${compact ? LAYOUT_TENTHS.compact.staff : LAYOUT_TENTHS.cozy.staff}</staff-distance></staff-layout></defaults>`;
}
/** <defaults> → 纸（按文件自己的 <scaling> 换成 mm 再认档）；没有页面设置 = undefined。只有 score.json 里没有纸张那几项（老文件、别家的谱）时门口才用它（17-1）。 */
function readPaper(root: El): ReadPaper | undefined {
  const d = kid(root, "defaults"), pl = kid(d, "page-layout");
  const n = (el: El | undefined, name: string) => { const v = childText(el, name); return v === undefined ? NaN : Number(v); };
  const mm = n(kid(d, "scaling"), "millimeters"), tn = n(kid(d, "scaling"), "tenths"), w = n(pl, "page-width"), h = n(pl, "page-height");
  if (!(mm > 0 && tn > 0 && w > 0 && h > 0)) return undefined;
  const k = mm / tn, pm = kid(pl, "page-margins"), mg = (name: string) => { const v = n(pm, name); return v >= 0 ? v * k : 15; };
  const sd = n(kid(d, "staff-layout"), "staff-distance"), density = sd > 0 && sd < 65 ? "compact" : "cozy";
  const p = detectPaper(w * k, h * k, { l: mg("left-margin"), r: mg("right-margin"), t: mg("top-margin"), b: mg("bottom-margin") }, k * 40, density);
  return p;   // 哪些算「跟着软件」由读文件的门口定（src/look paperChoicesOf，第 17 条 17-1），这里只照文件认出来
}
/** 作者栏 → 一块印在第一页右上（标题下面）的字：<credit><credit-words>，几行用换行隔开、右对齐（位置按纸算，tenths，y 从页底往上量）。 */
function creditXml(text: string, p: Paper): string {
  const t = (mm: number) => +(mm * tenthsPerMm(p)).toFixed(1);
  return `<credit page="1"><credit-words default-x="${t(p.widthMm - p.marginMm.r)}" default-y="${t(p.heightMm - p.marginMm.t - 12)}" justify="right" valign="top">${esc(text)}</credit-words></credit>`;
}
/** 读作者栏：第一页上不是标题 / 副标题 / 页码 / 声部名的那些 credit 字；都没有就从 <creator> 拼（v0.2.23 存的、别的软件的作词作曲），照当时纸上的样子写成几行。 */
function readCredits(root: El, title: string): string | undefined {
  const skip = new Set(["title", "subtitle", "page number", "part name"]);
  const blocks = kids(root, "credit").filter((c) => !kids(c, "credit-type").some((ct) => skip.has(text(ct).trim())))
    .map((c) => kids(c, "credit-words").map((w) => text(w)).join("\n").trim()).filter((s) => s && s !== title);
  if (blocks.length) return blocks.join("\n");
  const cr = kids(kid(root, "identification"), "creator"), by = (...types: string[]) => cr.filter((c) => types.includes(c.attrs.type ?? "")).map((c) => text(c).trim()).filter(Boolean);
  const ly = by("lyricist", "poet")[0], co = by("composer")[0], lines: string[] = [];
  if (ly && co && ly === co) lines.push(_t("{ly} 词曲", { ly })); else { if (ly) lines.push(_t("{ly} 词", { ly })); if (co) lines.push(_t("{co} 曲", { co })); }
  for (const a of by("arranger")) lines.push(_t("{a} 编曲", { a }));
  for (const c of cr) { const ty = c.attrs.type ?? ""; if (!["lyricist", "poet", "composer", "arranger"].includes(ty) && text(c).trim()) lines.push(`${ty ? `${ty}：` : ""}${text(c).trim()}`); }
  return lines.length ? lines.join("\n") : undefined;
}

// 修（2026-10-08 by Claude Opus 5.5）：力度 = <direction><dynamics>（声乐谱放谱上方：下面是歌词）；演奏法 = <notations><articulations>（呼吸 = breath-mark，挂在呼吸前那个音上）
const dynXml = (v: Dyn) => `<direction placement="above"><direction-type><dynamics><${v}/></dynamics></direction-type></direction>`;
/** 渐强渐弱（2026-10-08）：<wedge> 是一种 direction，和力度记号放在一起（谱上方）。 */
const wedgeXml = (type: "crescendo" | "diminuendo" | "stop", extra = "") => `<direction placement="above"><direction-type><wedge type="${type}" number="1"${extra}/></direction-type></direction>`;
/** 渐到（2026-10-08 深夜 Opus 5.5）：写成从上一个力度记号起的虚线 <wedge line-type="dashed">（别的软件照样渐变、照样画虚线），id 以 ramp- 开头 = 我们自己读回来时认出它是渐到、不变成手写的渐强渐弱。 */
const RAMP_ID = "ramp-";
const DYN_ORDER: readonly Dyn[] = DYNS;   // ppp…fff（v0.9.23）
const ART_XML: Record<Art, string> = { accent: "accent", marcato: "strong-accent", sfz: "sfz", fp: "fp", staccato: "staccato", tenuto: "tenuto", breath: "breath-mark", stress: "stress", unstress: "unstress", ghost: "", whisper: "", swellUp: "", swellDown: "", swellBoth: "", arpeggio: "" , roll: "" };   // arpeggio = <notations><arpeggiate/>（每个和弦音都写，下面）   // whisper = × 符头（<notehead>x</notehead>），同幽灵音不在 <articulations> 里   // ghost = 括号符头（<notehead parentheses="yes">），不在 <articulations> 里   // sfz / fp 写在 <notations><dynamics> 里
const NOTE_DYN: readonly Art[] = ["sfz", "fp"];
/** 别家谱里音上（或音前）的力度形状 → 我们的两个：突强一族 / 强后即弱一族。 */
const XML_NOTE_DYN: Record<string, Art> = { sfz: "sfz", sf: "sfz", sffz: "sfz", fz: "sfz", sfzp: "fp", fp: "fp", sfp: "fp" };
const XML_ART: Record<string, Art> = { accent: "accent", "strong-accent": "marcato", staccato: "staccato", tenuto: "tenuto", "breath-mark": "breath", stress: "stress", unstress: "unstress" };
/** 别家谱的力度归到这一版认的八档（v0.9.23 起 ppp / fff 原样；pppp 以上 / ffff 以上并到两头）；sfz / fp 这类认不了 = null（数出来报给人）。 */
const XML_DYN = (name: string): Dyn | null => ((DYNS as readonly string[]).includes(name) ? (name as Dyn) : /^p{4,}$/.test(name) ? "ppp" : /^f{4,}$/.test(name) ? "fff" : null);
/** 风格记号（拍子轻重；2026-10-08 深夜 Opus 5.5）：<direction><words>（别的软件照样显示那个字），id = groove.<预设>.<幅度百分数>.<token id>——
 *  我们自己读回来认 id 变回风格记号；别家谱里普通的 <words>（rit. / dolce…）照旧不读。 */
/** 踏板（11-1，2026-11-12）：延音 = <pedal start|stop|change number="1">；持音 = <pedal sostenuto|stop number="2">（和延音用 number 分开）；弱音 = 文字 una corda / tre corde（带我们的 id）。
 *  都带一个 <sound …-pedal> 给别的软件放。每一个都自己说清是哪一种、踩下 / 抬起 / 换踏板，不靠前文（设计第 13 节；user 11-12「踏板不能只写switch而是写清楚上下这样才鲁棒」）：
 *  <pedal> 带 id = pedal.<种类>.<动作>.<token id>，<sound> 写明 yes / no。读：先认我们的 id；没有 = 看同一个方向里的 <sound> 是哪一种踏板；都没有（别家谱只写了 <pedal>）才按 number 和前面的配对。 */
const PEDAL_ID = "pedal.";
const pedalXml = (t: PedalTok): string => {
  const on = t.act !== "up";
  if (t.which === "soft") return `<direction placement="below"><direction-type><words id="${PEDAL_ID}soft.${on ? "down" : "up"}.${t.id}">${on ? "una corda" : "tre corde"}</words></direction-type><sound soft-pedal="${on ? "yes" : "no"}"/></direction>`;
  const sus = t.which === "sustain", type = !on ? "stop" : sus ? (t.act === "change" ? "change" : "start") : "sostenuto";
  return `<direction placement="below"><direction-type><pedal type="${type}" number="${sus ? 1 : 2}" line="yes"${sus ? ' sign="yes"' : ""} id="${PEDAL_ID}${t.which}.${t.act}.${t.id}"/></direction-type><sound ${sus ? "damper" : "sostenuto"}-pedal="${on ? "yes" : "no"}"/></direction>`;
};
const GROOVE_ID = "groove.";
const grooveXml = (t: GrooveTok) => `<direction placement="above"><direction-type><words font-style="italic" id="${GROOVE_ID}${t.style}.${Math.round((t.amount ?? 1) * 100)}.${t.id}${t.shift ? ".2-3" : ""}">${esc(grooveLabel(t))}</words></direction-type></direction>`;
/** 谱内反复 / 跳转（2026-10-09 Opus 5.5；MusicXML 原生：<barline> 的 <repeat> / <ending>，<direction> 的 segno / coda / words + <sound dacapo / dalsegno / fine / tocoda>）。
 *  我们自己写的带 id = nav.<种类>.<token id>（读回来认种类；别家谱按 sound 的属性 / 字认）。 */
const NAV_ID = "nav.";
const navXml = (t: NavTok): string => {
  const id = `${NAV_ID}${t.what}.${t.id}`;
  if (t.what === "segno") return `<direction placement="above"><direction-type><segno id="${id}"/></direction-type><sound segno="segno"/></direction>`;
  if (t.what === "coda") return `<direction placement="above"><direction-type><coda id="${id}"/></direction-type><sound coda="coda"/></direction>`;
  if (t.what === "ending") return "";
  const snd = t.what === "fine" ? `fine="yes"` : t.what === "toCoda" ? `tocoda="coda"` : t.what.startsWith("dc") ? `dacapo="yes"` : `dalsegno="segno"`;
  return `<direction placement="above"><direction-type><words id="${id}" font-style="italic">${esc(NAV_LABEL[t.what])}</words></direction-type><sound ${snd}/></direction>`;
};
const tempoXml = (bpm: number) => `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`;
/** 一条声部 → 它的小节们（body = 每小节里的 XML 片段，manual = 这小节后面那条小节线是人插的）+ 还没写音高的音。first = 第一个声部（才写速度 / 排练记号）。 */
/** 谱号 → MusicXML <clef>（八度谱号 = <clef-octave-change>；v0.9.28）。 */
const CLEF_OC: Record<ClefName, number> = { G: 0, G8vb: -1, G8va: 1, G15ma: 2, F: 0, F8vb: -1, TAB6: 0, TAB4: 0 };
/** 人写明的和弦 → <harmony>（MusicXML 原生的和弦记号；种类的写法归乐理模块）。 */
function harmonyXml(h: ChordPin): string {
  const k = pinXmlKind(h.kind), alt = (tag: string, a: number) => (a ? `<${tag}-alter>${a}</${tag}-alter>` : "");
  return `<harmony><root><root-step>${h.root.step}</root-step>${alt("root", h.root.alter)}</root><kind${k.text ? ` text="${esc(k.text)}"` : ""}>${k.value}</kind>` +
    (h.bass ? `<bass><bass-step>${h.bass.step}</bass-step>${alt("bass", h.bass.alter)}</bass>` : "") + `</harmony>`;
}
/** <key>：小调多写一个 <mode>minor</mode>（v0.16.83；大调照旧只写 fifths，老歌存出来一个字节不变）。 */
const keyXml = (fifths: number, minor: boolean): string => `<key><fifths>${fifths}</fifths>${minor ? "<mode>minor</mode>" : ""}</key>`;
/** 六线谱 / 四线谱（v0.18.0）→ MusicXML 原生的 TAB 谱号 + <staff-details>（几条线、每根空弦是什么音：line 1 = 最下面那条 = 最低的弦）。写在 <attributes> 里 <clef> 后面。 */
const STEP_OF_PC = ["C", "C", "D", "D", "E", "F", "F", "G", "G", "A", "A", "B"], ALTER_OF_PC = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
export const tabDetailsXml = (c: ClefName, number?: number): string => {
  if (!isTabClef(c)) return "";
  const ss = TAB_STRINGS[c], n = ss.length;
  const tun = ss.slice().reverse().map((m, i) => `<staff-tuning line="${i + 1}"><tuning-step>${STEP_OF_PC[m % 12]}</tuning-step>${ALTER_OF_PC[m % 12] ? `<tuning-alter>${ALTER_OF_PC[m % 12]}</tuning-alter>` : ""}<tuning-octave>${Math.floor(m / 12) - 1}</tuning-octave></staff-tuning>`).join("");
  return `<staff-details${number ? ` number="${number}"` : ""}><staff-lines>${n}</staff-lines>${tun}</staff-details>`;
};
export const clefXml = (c: ClefName): string => { if (isTabClef(c)) return `<clef><sign>TAB</sign><line>${c === "TAB4" ? 3 : 5}</line></clef>`; const F = c === "F" || c === "F8vb", oc = CLEF_OC[c]; return `<clef><sign>${F ? "F" : "G"}</sign><line>${F ? 4 : 2}</line>${oc ? `<clef-octave-change>${oc}</clef-octave-change>` : ""}</clef>`; };
/** MusicXML <clef> → 谱号（中音 / 打击乐这些不认 = null）。TAB（v0.18.0）：lines = 同一个 <attributes> 里 <staff-details><staff-lines> 写的线数——四条 = 四线谱，别的 / 没写 = 六线谱
 *  （定弦跟着谱号走、照标准的；文件里写的别的定弦这一版不读）。 */
export function clefOfXml(sign: string | undefined, octave: string | undefined, lines?: number): ClefName | null {
  const oc = Number(octave ?? "0") || 0;
  if (sign === "TAB") return lines === 4 ? "TAB4" : "TAB6";
  if (sign === "G") return oc <= -1 ? "G8vb" : oc === 1 ? "G8va" : oc >= 2 ? "G15ma" : "G";
  if (sign === "F") return oc <= -1 ? "F8vb" : "F";
  return null;
}
/** 八度线 → <octave-shift>（8va = 谱上写低了 = type down；结束 = stop，size 跟着开着的那条）。 */
/** auto（v0.9.37）= 自动画的八度线：带 id="ms-auto-…"，别的软件照样画；自己读回来认出是自动的就跳过（自动的不存进谱、随时重算）。 */
let autoSeq = 0;
const ottavaXml = (shift: number, open: number, auto = false): string => {
  const id = () => (auto ? ` id="ms-auto-${++autoSeq}"` : "");
  const stop = open ? `<direction><direction-type><octave-shift type="stop" size="${open === 2 ? 15 : 8}"${id()}/></direction-type></direction>` : "";
  if (!shift) return stop;
  return stop + `<direction placement="${shift > 0 ? "above" : "below"}"><direction-type><octave-shift type="${shift > 0 ? "down" : "up"}" size="${shift === 2 ? 15 : 8}"${id()}/></direction-type></direction>`;
};
function partMeasures(toks: Token[], breaks: Map<number, string> | undefined, first: boolean, clef: ClefName = "G", staves: 1 | 2 = 1, sung?: readonly (string | null)[]): { measures: { body: string[]; manual: boolean }[]; unwritten: string[]; lastLen: number } {
  const staffs = staffOfTokens(toks, staves);
  const head = headLen(toks);
  const H = { fifths: DEFAULT_KEY, minor: false, beats: DEFAULT_TIME.beats, beatType: DEFAULT_TIME.beatType, bpm: DEFAULT_BPM };
  for (let i = 0; i < head; i++) { const t = toks[i]; if (t.kind === "key") { H.fifths = t.fifths; H.minor = t.mode === "minor"; } else if (t.kind === "time") { H.beats = t.beats; H.beatType = t.beatType; } else if (t.kind === "tempo") H.bpm = t.bpm; }
  const langs = sung ?? syllableLangs(toks);
  const measures: { body: string[]; manual: boolean }[] = [];
  let cur: string[] = [], ticks = 0, len = measureLen(H.beats, H.beatType);
  // 房子：开着的那一个（number 属性）；它后面有没有 :| 收（没有 = 最后一个房子，到这小节尾 discontinue）
  let ending: { num: string; closedByRepeat: boolean } | null = null;
  const endingCloses = (i: number) => { for (let j = i + 1; j < toks.length; j++) { const u = toks[j]; if (u.kind === "bar" && (u.repeat === "end" || u.repeat === "both")) return true; if ((u.kind === "nav" && u.what === "ending") || (u.kind === "bar" && u.repeat === "start")) return false; } return false; };   // 先遇到新的 |: = 没被 :| 收
  const close = (manual: boolean, right = "") => {
    if (ending && !ending.closedByRepeat && !right) { cur.push(`<barline location="right"><ending number="${ending.num}" type="discontinue"/></barline>`); ending = null; }
    if (right) cur.push(right);
    measures.push({ body: cur, manual }); cur = []; ticks = 0;
  };
  const clefs = staves === 2 ? `<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>` : clefXml(clef) + tabDetailsXml(clef);
  cur.push(`<attributes><divisions>${TPQ}</divisions>${keyXml(H.fifths, H.minor)}<time><beats>${H.beats}</beats><beat-type>${H.beatType}</beat-type></time>${clefs}</attributes>`);
  if (first) cur.push(tempoXml(H.bpm));
  // 歌词的 syllabic：按「这个词没完」（hyph）推；拖腔记号不打断一个词
  let prevHyph = false;
  const syllabic = (t: NoteTok) => { const s = t.hyph ? (prevHyph ? "middle" : "begin") : (prevHyph ? "end" : "single"); prevHyph = !!t.hyph; return s; };
  const unwritten: string[] = [];
  const nextTimed = (i: number) => { for (let j = i + 1; j < toks.length; j++) { const t = toks[j]; if (t.kind === "note" || t.kind === "rest") return t; } return null; };
  // 连线（2026-10-08）：一串「连到下一个」的音 = 一条 <slur>：头一个音 start，被连到的那个音 stop（后面没有音的那个标记不写，免得 start 没有 stop）
  const noteAt = (i: number, d: 1 | -1) => { for (let j = i + d; j >= 0 && j < toks.length; j += d) if (toks[j].kind === "note") return toks[j] as NoteTok; return null; };
  let ottOpen = 0, wedgeOpen = false;
  const slurs = (i: number, t: NoteTok) => { const pv = noteAt(i, -1), nx = noteAt(i, 1), out = !!t.slur && !!nx, into = !!pv?.slur;
    return `${into && !out ? `<slur type="stop" number="1"/>` : ""}${out && !into ? `<slur type="start" number="1"/>` : ""}`; };
  for (let i = head; i < toks.length; i++) {
    const t = toks[i];
    const br = breaks?.get(i);
    if (br !== undefined) {   // 纸界：这里起新的一页（小节先断开；第一个声部写排练记号 = 曲段名）
      if (wedgeOpen) { cur.push(wedgeXml("stop")); wedgeOpen = false; }   // 渐强渐弱不跨纸（user「不读下一张纸」）
      if (ticks > 0) close(false);
      cur.push(`<print new-page="yes"/>`);
      if (first && br) cur.push(`<direction placement="above"><direction-type><rehearsal>${esc(br)}</rehearsal></direction-type></direction>`);
    }
    if (t.kind === "bar" && t.repeat) {
      const fwd = `<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>`;
      const noteIn = cur.some((x) => x.startsWith("<note"));
      if (t.repeat === "start" && ticks === 0 && !noteIn) { cur.push(fwd); continue; }   // 小节开头（纸头）的 |:：不开一个空小节
      let right = "";
      if (t.repeat === "end" || t.repeat === "both") {
        const stop = ending && ending.closedByRepeat ? `<ending number="${ending.num}" type="stop"/>` : "";
        right = `<barline location="right"><bar-style>light-heavy</bar-style>${stop}<repeat direction="backward"${t.times && t.times > 2 ? ` times="${t.times}"` : ""}/></barline>`;
        if (stop) ending = null;
      }
      close(true, right);
      if (t.repeat === "start" || t.repeat === "both") cur.push(fwd);
      continue;
    }
    if (t.kind === "bar") { close(true, t.style ? `<barline location="right"><bar-style>${t.style === "double" ? "light-light" : "light-heavy"}</bar-style></barline>` : ""); continue; }   // 段落线 / 终止线（v0.9.32）
    if (t.kind === "nav") {
      if (t.what === "ending") {
        if (ticks >= len) close(false);
        const num = (t.nums ?? [1]).join(", ");
        cur.push(`<barline location="left"><ending number="${num}" type="start">${esc(endingLabel(t.nums))}</ending></barline>`);
        ending = { num, closedByRepeat: endingCloses(i) };
      } else {
        if ((t.what === "segno" || t.what === "coda") && ticks >= len) close(false);   // Segno / Coda 在下一小节开头；D.C. / Fine / To Coda 在这小节尾（满了也不开新的）
        cur.push(navXml(t));
      }
      continue;
    }
    if (t.kind === "key" || t.kind === "time" || t.kind === "tempo") {
      if (ticks >= len || (t.kind === "time" && ticks > 0)) close(false);   // 满了的小节先断开；拍号变了从新小节开始
      if (t.kind === "key") cur.push(`<attributes>${keyXml(t.fifths, t.mode === "minor")}</attributes>`);
      else if (t.kind === "time") { cur.push(`<attributes><time><beats>${t.beats}</beats><beat-type>${t.beatType}</beat-type></time></attributes>`); len = measureLen(t.beats, t.beatType); }
      else if (first) cur.push(tempoXml(t.bpm));
      continue;
    }
    // 渐强渐弱（记号）：这儿 <wedge> start；下一个力度记号 / 下一个渐强渐弱 / 纸界 / 谱尾 = stop（终点就是那个力度记号）
    if (t.kind === "dyn") {
      if (ticks >= len) close(false); if (wedgeOpen) { cur.push(wedgeXml("stop")); wedgeOpen = false; } cur.push(dynXml(t.value));
      let end = toks.length; for (const b of breaks?.keys() ?? []) if (b > i && b < end) end = b;   // 渐到不跨纸
      const j = rampTarget(toks, i, end);
      if (j >= 0) { const a = DYN_ORDER.indexOf(t.value), b = DYN_ORDER.indexOf((toks[j] as Extract<Token, { kind: "dyn" }>).value);
        if (a !== b) { cur.push(wedgeXml(b > a ? "crescendo" : "diminuendo", ` line-type="dashed" id="${RAMP_ID}${toks[j].id}"`)); wedgeOpen = true; } }
      continue;
    }
    if (t.kind === "hairpin") { if (ticks >= len) close(false); if (wedgeOpen) cur.push(wedgeXml("stop")); cur.push(wedgeXml(t.dir === "cresc" ? "crescendo" : "diminuendo")); wedgeOpen = true; continue; }
    if (t.kind === "groove") { if (ticks >= len) close(false); cur.push(grooveXml(t)); continue; }
    if (t.kind === "pedal") { if (ticks >= len) close(false); cur.push(pedalXml(t)); continue; }   // 踏板（11-1）
    // 谱号记号（v0.9.28）：小节中间的 <attributes><clef>。大谱表的那一段里也照写（<clef number="1"> = 上面那一行从这里换谱号）：我们自己画大谱表时不看它（上高音下低音是固定的），
    //   但它是人放的记号——原来这里跳过不写 = 那一段选过大谱表、存一次，中途的换谱号记号就悄悄没了，再改回一行也找不回来（Claude Fable 5.2 2026-11-10 复查 v0.16.88 时查出）。
    if (t.kind === "clef") { if (ticks >= len) close(false); cur.push(`<attributes>${staves === 1 ? clefXml(t.clef) + tabDetailsXml(t.clef) : clefXml(t.clef).replace("<clef>", '<clef number="1">') + tabDetailsXml(t.clef, 1)}</attributes>`); continue; }
    if (t.kind === "ottava") { if (ticks >= len) close(false); const x = ottavaXml(t.shift, ottOpen, !!t.auto); if (x) cur.push(x); ottOpen = t.shift; continue; }   // 八度线（v0.9.28；auto = 自动画的，v0.9.37）
    if (t.kind !== "note" && t.kind !== "rest") continue;
    let left = t.dur, k = 0;
    const tieOut = t.kind === "note" && nextTimed(i)?.kind === "note" && (nextTimed(i) as NoteTok).tie;
    let lyricDone = false;
    while (left > 0.5) {
      if (ticks >= len) close(false);
      const piece = Math.min(left, len - ticks), firstPiece = k === 0, last = left - piece <= 0.5;
      const ty = noteType(piece);
      const id = `${t.kind === "note" ? "n" : "r"}${t.id}${firstPiece ? "" : `-${k + 1}`}`;
      let x = `<note id="${id}">`;
      if (t.kind === "rest") x += `<rest/><duration>${Math.round(piece)}</duration>`;
      else {
        const tieIn = firstPiece ? !!t.tie : true, tieOn = last ? tieOut : true;
        x += pitchXml(effectivePitch(toks, i)) + `<duration>${Math.round(piece)}</duration>` + (tieIn ? `<tie type="stop"/>` : "") + (tieOn ? `<tie type="start"/>` : "");
      }
      x += `<voice>1</voice>`;
      // 元素顺序照 MusicXML 4.0：type / dot / time-modification 之后才是 staff，再后面 notations / lyric（v0.6.8 之前 staff 写在 type 前面）
      const typeXml = ty ? `<type>${ty.type}</type>` + "<dot/>".repeat(ty.dots) + (ty.tuplet ? `<time-modification><actual-notes>${ty.tuplet[0]}</actual-notes><normal-notes>${ty.tuplet[1]}</normal-notes></time-modification>` : "") : "";
      const staffXml = staves === 2 ? `<staff>${staffs[i]}</staff>` : "";
      const ghostH = t.kind === "note" && (t.art ?? []).includes("ghost"), whisperH = t.kind === "note" && (t.art ?? []).includes("whisper");
      const headXml = ghostH || whisperH ? `<notehead${ghostH ? ` parentheses="yes"` : ""}>${whisperH ? "x" : "normal"}</notehead>` : "";   // 幽灵音 = 括号符头、气声 = × 符头（念白 / 说唱 / Sprechstimme 的标准写法；顺序：stem 之后、staff 之前）
      x += typeXml + headXml + staffXml;
      const chordXml: string[] = [];
      if (t.kind === "note") {
        const tieIn = firstPiece ? !!t.tie : true, tieOn = last ? tieOut : true;
        // 演奏法：跳音 / 重音 / 保持挂在第一段，呼吸挂在最后一段（音被小节线拆开时）
        const arts = (t.art ?? []).filter((a) => !!ART_XML[a] && (a === "breath" ? last : firstPiece)), noteDyn = arts.filter((a) => NOTE_DYN.includes(a)), artic = arts.filter((a) => !NOTE_DYN.includes(a));   // 没有 MusicXML 写法的（幽灵音 / 气声走符头，音内起伏存 score.json）不进 <articulations>, noteDyn = arts.filter((a) => NOTE_DYN.includes(a)), artic = arts.filter((a) => !NOTE_DYN.includes(a));
        // 出声的换气（NoteTok.inhale）= 呼吸记号旁边一个 <other-articulation>（别的软件照样认得是换气，只是不知道要出声）
        const inhaleXml = (a: Art) => (a === "breath" && t.inhale ? `<other-articulation>${t.inhale === "big" ? "inhale-big" : "inhale"}</other-articulation>` : "");
        const artXml = (artic.length ? `<articulations>${artic.map((a) => `<${ART_XML[a]}/>` + inhaleXml(a)).join("")}</articulations>` : "") + (noteDyn.length ? `<dynamics>${noteDyn.map((a) => `<${ART_XML[a]}/>`).join("")}</dynamics>` : "");
        const slurXml = firstPiece ? slurs(i, t) : "";
        const arpXml = firstPiece && (t.art ?? []).includes("arpeggio") ? "<arpeggiate/>" : "";   // 琶音（v0.9.45）：和弦里每个音都标（MusicXML 的规矩）
        const rollXml = (t.art ?? []).includes("roll") ? `<ornaments><tremolo type="single">3</tremolo></ornaments>` : "";   // 滚奏（v0.16.64）：三道斜线 = 不定拍的颤音；跨小节切开的每一段都标（每段都在滚）
        if (tieIn || tieOn || artXml || slurXml || arpXml || rollXml) x += `<notations>${tieIn ? `<tied type="stop"/>` : ""}${tieOn ? `<tied type="start"/>` : ""}${slurXml}${artXml}${arpXml}${rollXml}</notations>`;
        // 叠音：跟在后面的 <chord/> 音（同时值、同连音线；歌词、演奏法只在第一个上）
        for (const [ci, cp] of (t.chord ?? []).entries()) {
          chordXml.push(`<note id="${id}c${ci + 1}"><chord/>` + pitchXml(cp) + `<duration>${Math.round(piece)}</duration>` + (tieIn ? `<tie type="stop"/>` : "") + (tieOn ? `<tie type="start"/>` : "") + `<voice>1</voice>` +
            typeXml + headXml + staffXml + (tieIn || tieOn || arpXml ? `<notations>${tieIn ? `<tied type="stop"/>` : ""}${tieOn ? `<tied type="start"/>` : ""}${arpXml}</notations>` : "") + `</note>`);
        }
        if (!lyricDone && t.lyric) {
          if (t.lyric === MELISMA_MARK) x += `<lyric number="1"><extend/></lyric>`;
          else {   // 一个音上几个音节（「+」连着的）= <elision/> 隔开的几段 text（MusicXML 的标准写法）
            const lang = esc(langs[i] ?? "ja"), parts = t.lyric.split(ELISION);
            x += `<lyric number="1"><syllabic>${syllabic(t)}</syllabic><text xml:lang="${lang}">${esc(parts[0])}</text>` +
              parts.slice(1).map((p) => `<elision/><syllabic>single</syllabic><text xml:lang="${lang}">${esc(p)}</text>`).join("") + `</lyric>`;
          }
        }
        lyricDone = true;
      }
      x += `</note>`;
      if (firstPiece && t.kind === "note" && t.harm) cur.push(harmonyXml(t.harm));   // 人写明的和弦（v0.16.87）：紧挨在这个音前面一个 <harmony>
      cur.push(x);
      for (const cx of chordXml) cur.push(cx);
      ticks += piece; left -= piece; k++;
    }
    if (t.kind === "note" && !t.pitch) unwritten.push(`n${t.id}`);
  }
  if (wedgeOpen) cur.push(wedgeXml("stop"));   // 渐强渐弱一直到谱尾
  if (cur.length || !measures.length) close(false);
  return { measures, unwritten, lastLen: len };
}

/** 几条声部 → 整份 MusicXML。manualBars = 声部 id → 人插的小节线（小节序号，1 起）；unwritten = 还没写音高的音（note id，各声部一起）。 */
export function writeMusicXml(doc: ScoreXml, meta: WriteMeta): Written {
  const paper = doc.paper;   // 「现在怎么画」那一份算出来的纸（src/look；17-1 起调用方必给，这里不垫默认）
  autoSeq = 0;   // 自动八度线的 id 在这一份文件里唯一
  const built = doc.parts.map((p, k) => ({ p, ...partMeasures(p.tokens, p.breaks, k === 0, p.info.clef ?? "G", p.info.staves === 2 ? 2 : 1, p.langs) }));
  const nMeas = Math.max(0, ...built.map((b) => b.measures.length));
  const manualBars: Record<string, number[]> = {}, unwritten: string[] = [];
  const bodies = built.map((b) => {
    const mb: number[] = [];
    const ms = b.measures.map((m, n) => { if (m.manual) mb.push(n + 1); return `<measure number="${n + 1}">${m.body.join("")}</measure>`; });
    // 别的声部小节更多：这边补整小节休止（别的软件要各声部小节数一样；自家读时按 token 复原、不看这些）
    if (doc.padMeasures) for (let n = b.measures.length; n < nMeas; n++) ms.push(`<measure number="${n + 1}"><note><rest measure="yes"/><duration>${Math.round(b.lastLen)}</duration><voice>1</voice></note></measure>`);
    manualBars[b.p.info.id] = mb; unwritten.push(...b.unwritten);
    return `<part id="${b.p.info.id}">\n${ms.join("\n")}\n</part>`;
  });
  const partList = doc.parts.map(({ info: P }) =>
    `<score-part id="${P.id}"><part-name>${esc(P.name)}</part-name><score-instrument id="${P.id}-I1"><instrument-name>${esc(P.instrumentName)}</instrument-name>${P.sound ? `<instrument-sound>${esc(P.sound)}</instrument-sound>` : ""}${P.variant ? `<virtual-instrument><virtual-library>${esc(P.variant.library)}</virtual-library><virtual-name>${esc(P.variant.name)}</virtual-name></virtual-instrument>` : ""}</score-instrument><midi-instrument id="${P.id}-I1"><midi-program>${P.program}</midi-program>${P.volume !== undefined ? `<volume>${P.volume}</volume>` : ""}${P.pan !== undefined ? `<pan>${P.pan}</pan>` : ""}</midi-instrument></score-part>`).join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
${doc.title ? `<work><work-title>${esc(doc.title)}</work-title></work>\n` : ""}${doc.movementTitle ? `<movement-title>${esc(doc.movementTitle)}</movement-title>\n` : ""}<identification>${doc.rights ? `<rights>${esc(doc.rights)}</rights>` : ""}<encoding><software>${esc(meta.software)}</software><encoding-date>${esc(meta.date)}</encoding-date></encoding></identification>
${defaultsXml(paper)}
${doc.credits ? creditXml(doc.credits, paper) + "\n" : ""}<part-list>${partList}</part-list>
${bodies.join("\n")}
</score-partwise>
`;
  return { xml, manualBars, unwritten };
}

export interface ReadPart { id: string; name: string; instrumentName?: string; sound?: string; program?: number; variant?: string; volume?: number; pan?: number; clef?: ClefName; staves?: 2 }   // clef = 第一个 <clef>（F = 低音；别的谱号先按高音）；staves = <staves> 2 = 大谱表
/** 读谱认得的方向记号（direction-type 下面的元素；pedal / words 在上面单独数）。 */
const DIR_READ = new Set(["octave-shift", "dynamics", "wedge", "metronome", "segno", "coda", "words", "pedal"]);
/** 认不得、但常见的几种，数的时候说人话（其余 = 「别的方向记号」）。 */
const DIR_LABEL: Record<string, () => string> = { rehearsal: () => _t("排练记号"), dashes: () => _t("虚线（如渐强渐弱的延续线）"), bracket: () => _t("括线"), "string-mute": () => _t("弱音器记号"), "harp-pedals": () => _t("竖琴踏板图"), damp: () => _t("止音记号"), "damp-all": () => _t("止音记号") };
export interface ReadScore { title: string; movementTitle: string; paper?: ReadPaper; credits?: string; rights?: string; parts: { info: ReadPart; tokens: Token[] }[]; dropped: Record<string, number>;
  /** 第一个声部的谱头这一份文件没写、用了这一版的默认开的（新建的谱头 NEW_SONG_HEAD：♩=90 / C 大调 / 4/4）：别家的谱打开时照实说一句（第 16 条，全表 2-11）。自家文件三样都写。 */
  unwrittenHead: { tempo: boolean; key: boolean; time: boolean } }
export interface ReadHints { manualBars?: Record<string, number[]>; unwritten?: string[] }   // 自家文件的 .moonsinger/score.json（这张纸的）；别家文件 = 没有

/** MusicXML → 每个声部一串 token（id 在这份文件里唯一；调用方拼进歌时再错开）。hints 没给（别的软件存的）= 每条小节线都当人插的（编辑器只画人插的小节线）。
 *  别的声部没写速度（自家文件只写第一个声部的）= 谱头抄第一个声部的。 */
export function readMusicXml(xml: string, hints?: ReadHints): ReadScore {
  const root = parseXml(xml);
  if (root.name === "score-timewise") throw new Error(_t("这份 MusicXML 是 timewise 排法，这一版只读 partwise"));
  if (root.name !== "score-partwise") throw new Error(_t("这不是 MusicXML 乐谱（根元素是 <{name}>）", { name: root.name }));
  const dropped: Record<string, number> = {};
  const drop = (what: string) => { dropped[what] = (dropped[what] ?? 0) + 1; };
  const infos: ReadPart[] = kids(kid(root, "part-list"), "score-part").map((sp) => {
    const si = kid(sp, "score-instrument"), mi = kid(sp, "midi-instrument"), vi = kid(si, "virtual-instrument");
    const num = (s?: string) => (s === undefined || s === "" ? undefined : Number(s));
    return { id: sp.attrs.id, name: childText(sp, "part-name") ?? "", instrumentName: childText(si, "instrument-name"), sound: childText(si, "instrument-sound"), program: num(childText(mi, "midi-program")),
      variant: childText(vi, "virtual-name"), volume: num(childText(mi, "volume")), pan: num(childText(mi, "pan")) };
  });
  const partEls = kids(root, "part");
  if (!partEls.length) throw new Error(_t("这份 MusicXML 里没有声部"));
  const title = childText(kid(root, "work"), "work-title") ?? "", movementTitle = childText(root, "movement-title") ?? "";
  const unwritten = new Set(hints?.unwritten ?? []);
  const usedIds = new Set<number>();
  const takeId = (s: string | undefined): number | null => { const m = s ? /^[nr](\d+)$/.exec(s) : null; if (!m) return null; const n = +m[1]; if (usedIds.has(n)) return null; usedIds.add(n); return n; };
  /** <notations><articulations> → 音上的演奏法（这一版认跳音 / 重音 / 保持 / 呼吸；别的数出来报）。 */
  let pendingAttack: Art | null = null;
  let pendingRamp = false;
  const pedalNum = new Map<string, PedalKind>();   // 踏板（11-1）：<pedal number> 正踩着的是哪一种（stop 按 number 认是哪一种抬起）
  /** 刚读到、还没挂上音的 <harmony>（v0.16.87，user 11-10「三可以接」）：紧跟着的那个音开头 = 挂上去；中间隔了休止 / 别的声部 / 小节尾 = 丢掉并数出来。 */
  let pendingHarm: ChordPin | null = null;
  const dropHarm = () => { if (pendingHarm) { drop(_t("和弦记号（没标在一个音的开头）")); pendingHarm = null; } };
  const readHarmony = (h: El): void => {
    dropHarm();   // 前一个还没挂上又来一个
    if (Number(childText(h, "offset") ?? "0")) { drop(_t("和弦记号（没标在一个音的开头）")); return; }   // 标在一个长音中间
    const root = kid(h, "root"), kd = kid(h, "kind"), step = root ? childText(root, "root-step")?.trim() : undefined;
    const kind = kd && !kids(h, "degree").length ? xmlKindToPin(text(kd).trim(), kd.attrs.text) : null;   // 带 <degree> 的（7♯11 这类）不认：只读种类会读错
    if (!step || !/^[A-G]$/.test(step) || !kind) { drop(_t("和弦记号（这一版不认的种类）")); return; }
    const alterOf = (el: El, tag: string): number => { const a = Math.round(Number(childText(el, `${tag}-alter`) ?? "0")); return a >= -2 && a <= 2 ? a : 0; };
    const r = { step: step as Pitch["step"], alter: alterOf(root!, "root") };
    const bs = kid(h, "bass"), bstep = bs ? childText(bs, "bass-step")?.trim() : undefined;
    const b = bs && bstep && /^[A-G]$/.test(bstep) ? { step: bstep as Pitch["step"], alter: alterOf(bs, "bass") } : null;
    const same = b && midiOf({ ...b, octave: 4 }) % 12 === midiOf({ ...r, octave: 4 }) % 12;
    pendingHarm = { root: r, kind, ...(b && !same ? { bass: b } : {}) };
  };   // 读到我们写的渐到虚线 wedge（id ramp-…）= 下一个力度记号是渐到
  const addArts = (tok: NoteTok, note: El) => {
    const set = new Set(tok.art ?? []);
    for (const nn of kids(note, "notations")) for (const ar of kids(nn, "articulations")) for (const e of kids(ar)) {
      if (e.name === "other-articulation") { const v = text(e).trim(); if (v === "inhale" || v === "inhale-big") { tok.inhale = v === "inhale-big" ? "big" : "soft"; continue; } }   // 我们写的出声的换气
      const a = XML_ART[e.name]; if (a) set.add(a); else drop(_t("演奏法记号（这一版不认的）"));
    }
    for (const nn of kids(note, "notations")) for (const dy of kids(nn, "dynamics")) for (const e of kids(dy)) { const a = XML_NOTE_DYN[e.name]; if (a) set.add(a); else drop(_t("力度记号（这一版不认的，如 sfz）")); }
    if (pendingAttack) { set.add(pendingAttack); pendingAttack = null; }   // 音前面那个方向里的 sfz / fp：挂到这个音上
    if (kids(note, "notehead").some((h) => h.attrs.parentheses === "yes")) set.add("ghost");   // 括号符头 = 幽灵音
    if (kids(note, "notations").some((nn) => kids(nn, "arpeggiate").length > 0)) set.add("arpeggio");   // 琶音（和弦里哪个音标了都算这个和弦的）
    // 滚奏（v0.16.64）：单音颤音三道以上斜线 = 不定拍（我们的滚奏）；一两道 = 按拍子重复（八分 / 十六分），这一版不认、说出来
    for (const nn of kids(note, "notations")) for (const or of kids(nn, "ornaments")) for (const tr of kids(or, "tremolo")) {
      if ((tr.attrs.type ?? "single") === "single" && Number(text(tr).trim() || "3") >= 3) set.add("roll"); else drop(_t("按拍子重复的颤音（一两道斜线）"));
    }
    if (kids(note, "notehead").some((h) => text(h).trim() === "x")) set.add("whisper");   // × 符头 = 气声（念白 / 说唱；别家的鼓谱 × 读进来也是它——乐器不认，画灰，不影响出声）
    const att = ATTACKS.filter((x) => set.has(x)); if (att.length > 1) for (const x of att.slice(0, -1)) set.delete(x);   // 音头那一组只留一个（后来的）
    const art = ARTS.filter((a) => set.has(a));
    if (art.length) tok.art = art;
    if (tok.inhale && !set.has("breath")) delete tok.inhale;   // 出声的换气只跟着呼吸
  };
  /** <notations><slur> → 这一串音「连到下一个」（start 的那个起、stop 的那个前一个止；按 number 分开数，有一条开着就算连着）。 */
  const slurEvents = (note: El, open: Set<string>) => {
    const sl = kids(note, "notations").flatMap((nn) => kids(nn, "slur"));
    for (const e of sl) if (e.attrs.type === "stop") open.delete(e.attrs.number ?? "1");
    for (const e of sl) if (e.attrs.type === "start") open.add(e.attrs.number ?? "1");
  };
  const tempoOf = (el: El): number | null => { const s = el.name === "sound" ? el : kid(el, "sound"); const v = s?.attrs.tempo; return v ? Math.round(Number(v)) : null; };
  const parts = partEls.map((pe, pi) => {
    const pid = pe.attrs.id ?? `P${pi + 1}`, info: ReadPart = infos.find((x) => x.id === pid) ?? { id: pid, name: "" };
    const manual = hints?.manualBars ? new Set(hints.manualBars[pid] ?? []) : null;
    const H = { ...NEW_SONG_HEAD, gotKey: false, gotTime: false, gotTempo: false };   // 没写的 = 新建的谱头（模板「谱的扩展」的 head；打开时说一句，headNotice）
    // 谱头 = 第一个音之前、每种记号第一次出现的那个；同一种再出现（谱头后面紧跟着插的）= 记号 token
    const body: Token[] = [];
    let headPhase = true, divisions = TPQ, voice: string | null = null;
    const openSlurs = new Set<string>();
    const mark = (t: Token) => { body.push(t); };
    const measures = kids(pe, "measure");
    measures.forEach((m, mi) => {
      let rightRepeat: { times: number } | null = null;   // 这小节右边的 :|（读完这小节补小节线时用）
      let rightStyle: "double" | "final" | null = null;   // 这小节右边的段落线 ‖ / 终止线（v0.9.32）
      for (const c of kids(m)) {
        if (c.name === "barline") {   // 谱内反复：|: 挂在前面那条小节线上（纸头 = 补一条）；房子 = 这小节开头一个记号；:| 等这小节读完
          const loc = c.attrs.location ?? "right", rp = kid(c, "repeat"), en = kid(c, "ending");
          if (loc === "left" && rp?.attrs.direction === "forward") {
            const last = body[body.length - 1];
            if (last && last.kind === "bar") last.repeat = last.repeat === "end" || last.repeat === "both" ? "both" : "start";
            else body.push({ kind: "bar", id: 0, repeat: "start" });
          }
          if (loc === "left" && en && en.attrs.type === "start") {
            const nums = (en.attrs.number ?? "1").split(/[,\s]+/).map(Number).filter((x) => Number.isInteger(x) && x > 0);
            body.push({ kind: "nav", id: 0, what: "ending", nums: nums.length ? nums : [1] });
          }
          if (loc !== "left" && rp?.attrs.direction === "backward") rightRepeat = { times: Math.max(2, Number(rp.attrs.times ?? "2") || 2) };
          else if (loc !== "left") { const bs = childText(c, "bar-style"); if (bs === "light-light") rightStyle = "double"; else if (bs === "light-heavy") rightStyle = "final"; }
          continue;
        }
        if (c.name === "attributes") {
          const d = childText(c, "divisions"); if (d) divisions = Number(d);
          // 谱号（v0.9.28）：这份里第一个 <clef> = 开头的谱号（info.clef）；后面的 = 中间换谱号（记号）；八度谱号认 <clef-octave-change>。
          //   上面那一行（没写 number / number="1"）的都读成记号——大谱表的声部也读（2026-11-10 起：原来大谱表的一律不读 = 悄悄丢）；下面那一行的换谱号这一版没有地方放 = 数出来报。
          const cl = kid(c, "clef");
          if (cl) {
            const sd = kid(c, "staff-details"), cn = clefOfXml(childText(cl, "sign"), childText(cl, "clef-octave-change"), sd ? Number(childText(sd, "staff-lines") ?? "0") || undefined : undefined), upper = (cl.attrs.number ?? "1") === "1";
            if (info.clef === undefined) info.clef = cn ?? "G";
            else if (cn && upper) mark({ kind: "clef", id: 0, clef: cn });
            else if (!upper) drop(_t("大谱表下面一行的换谱号"));
          }
          if (Number(childText(c, "staves") ?? "1") >= 2) info.staves = 2;
          const key = kid(c, "key"), time = kid(c, "time");
          if (key && childText(key, "fifths") !== undefined) { const f = Number(childText(key, "fifths")), mi = childText(key, "mode")?.trim() === "minor"; if (headPhase && !H.gotKey) { H.fifths = f; H.minor = mi; H.gotKey = true; } else mark({ kind: "key", id: 0, fifths: f, ...(mi ? { mode: "minor" as const } : {}) }); }   // <mode>minor</mode> = 小调；别的调式（dorian…）当大调
          if (time && childText(time, "beats")) { const b = Number(childText(time, "beats")), bt = Number(childText(time, "beat-type")); if (headPhase && !H.gotTime) { H.beats = b; H.beatType = bt; H.gotTime = true; } else mark({ kind: "time", id: 0, beats: b, beatType: bt }); }
        } else if (c.name === "direction" || c.name === "sound") {
          const bpm = tempoOf(c);
          let wordsUsed = !!bpm;   // 这一条方向记号里的文字被认走了没有（速度的文字、风格 / 反复）：没认走的下面数出来
          if (bpm) { if (headPhase && !H.gotTempo) { H.bpm = bpm; H.gotTempo = true; } else mark({ kind: "tempo", id: 0, bpm }); }
          // 八度线（v0.9.28）：down = 8va（15 = 15ma），up = 8vb，stop = 结束；紧跟着结束的开头 = 换了一种（并成一个记号）
          for (const dt of c.name === "direction" ? kids(c, "direction-type") : []) for (const os of kids(dt, "octave-shift")) {
            const ty = os.attrs.type, size = Number(os.attrs.size ?? "8"), shift = (ty === "down" ? (size >= 15 ? 2 : 1) : ty === "up" ? -1 : 0) as -1 | 0 | 1 | 2;
            if (ty !== "down" && ty !== "up" && ty !== "stop") continue;
            if ((os.attrs.id ?? "").startsWith("ms-auto")) continue;   // 自动画的八度线（v0.9.37）：不变成手写记号，读进来照样自动重算
            const lastTok = body[body.length - 1];
            if (shift && lastTok?.kind === "ottava" && lastTok.shift === 0) lastTok.shift = shift; else mark({ kind: "ottava", id: 0, shift });
          }
          for (const dt of c.name === "direction" ? kids(c, "direction-type") : []) for (const dy of kids(dt, "dynamics")) for (const e of kids(dy)) {
            const v = XML_DYN(e.name), na = XML_NOTE_DYN[e.name];
            if (v) { mark({ kind: "dyn", id: 0, value: v, ...(pendingRamp ? { ramp: true as const } : {}) }); pendingRamp = false; } else if (na) pendingAttack = na; else drop(_t("力度记号（这一版不认的，如 sfz）"));   // sfz / fp 写在音前面的方向里 = 挂到下一个音上
          }
          for (const dt of c.name === "direction" ? kids(c, "direction-type") : []) for (const w of kids(dt, "wedge")) {   // 渐强渐弱：start = 这儿一个记号；stop 不存（终点 = 下一个力度记号）
            const ty = w.attrs.type;
            if ((ty === "crescendo" || ty === "diminuendo") && (w.attrs.id ?? "").startsWith(RAMP_ID)) pendingRamp = true;   // 渐到：不变成手写的渐强渐弱
            else if (ty === "crescendo" || ty === "diminuendo") mark({ kind: "hairpin", id: 0, dir: ty === "crescendo" ? "cresc" : "dim" });
          }
          for (const dt of c.name === "direction" ? kids(c, "direction-type") : []) for (const w of kids(dt, "words")) {   // 风格记号：只认我们自己写的（id 打头 groove.）
            const g = /^groove\.([a-z][a-z0-9-]*)\.(\d+)\./.exec(w.attrs.id ?? "");
            if (g) { wordsUsed = true; const a = Number(g[2]) / 100; mark({ kind: "groove", id: 0, style: g[1], ...(a !== 1 ? { amount: a } : {}), ...(/\.2-3$/.test(w.attrs.id ?? "") ? { shift: true as const } : {}) }); }   // .2-3 = 错开一小节（2026-10-09）
          }
          // 谱内反复 / 跳转：自家写的认 id（nav.<种类>.）；别家谱认 <segno/> <coda/> 和 <sound> 的 dacapo / dalsegno / fine / tocoda（字里有 Fine / Coda = al Fine / al Coda）
          {
            const dts = c.name === "direction" ? kids(c, "direction-type") : [], words = dts.flatMap((dt) => kids(dt, "words"));
            const own = words.map((w) => /^nav\.([a-zA-Z]+)\./.exec(w.attrs.id ?? "")?.[1]).find((x): x is string => !!x && x in NAV_LABEL);
            const snd = c.name === "sound" ? c : kid(c, "sound"), wt = words.map((w) => text(w)).join(" ");
            let what: Exclude<NavWhat, "ending"> | null = own ? (own as Exclude<NavWhat, "ending">) : null;
            if (!what && dts.some((dt) => kid(dt, "segno"))) what = "segno";
            else if (!what && dts.some((dt) => kid(dt, "coda"))) what = "coda";
            else if (!what && snd) {
              const al = /fine/i.test(wt) ? "Fine" : /coda/i.test(wt) ? "Coda" : "";
              if (snd.attrs.dacapo === "yes") what = al === "Fine" ? "dcFine" : al === "Coda" ? "dcCoda" : "dc";
              else if (snd.attrs.dalsegno) what = al === "Fine" ? "dsFine" : al === "Coda" ? "dsCoda" : "ds";
              else if (snd.attrs.tocoda) what = "toCoda";
              else if (snd.attrs.fine) what = "fine";
            }
            if (what) { wordsUsed = true; mark({ kind: "nav", id: 0, what }); }
          }
          // 踏板（11-1）：<pedal> 按 type / number 认；没有 <pedal> 的认 <sound> 里的 damper / sostenuto / soft-pedal（别的软件只写了声音的、我们自己的弱音）
          {
            const peds = c.name === "direction" ? kids(c, "direction-type").flatMap((dt) => kids(dt, "pedal")) : [];
            const snd = c.name === "sound" ? c : kid(c, "sound");
            const ped = (which: PedalKind, act: PedalTok["act"]) => mark({ kind: "pedal", id: 0, which, act });
            const sndWhich: PedalKind | null = snd ? (snd.attrs["sostenuto-pedal"] !== undefined ? "sostenuto" : snd.attrs["damper-pedal"] !== undefined ? "sustain" : null) : null;
            for (const pe of peds) {
              const ty = pe.attrs.type, num = pe.attrs.number ?? "1";
              const own = /^pedal\.(sustain|sostenuto)\.(down|up|change)\.\d+$/.exec(pe.attrs.id ?? "");
              if (own) { const w = own[1] as PedalKind; ped(w, own[2] as PedalTok["act"]); if (own[2] === "up") pedalNum.delete(num); else pedalNum.set(num, w); continue; }   // 我们自己写的：id 说清了，不看前文
              if (ty === "start") { ped("sustain", "down"); pedalNum.set(num, "sustain"); }
              else if (ty === "sostenuto") { ped("sostenuto", "down"); pedalNum.set(num, "sostenuto"); }
              else if (ty === "change") { ped("sustain", "change"); pedalNum.set(num, "sustain"); }
              else if (ty === "stop") { ped(sndWhich ?? pedalNum.get(num) ?? "sustain", "up"); pedalNum.delete(num); }   // 哪一种抬起：同一个方向里的 <sound> 写明了就照它；别家谱只写了 <pedal> 才按 number 配对
            }
            if (!peds.length && snd) {
              const v = (k: string) => { const a = snd.attrs[k]; return a === undefined ? null : a === "no" || a === "0" ? "up" : "down"; };
              for (const [k, which] of [["damper-pedal", "sustain"], ["sostenuto-pedal", "sostenuto"], ["soft-pedal", "soft"]] as const) { const a = v(k); if (a) { ped(which, a); if (which === "soft") wordsUsed = true; } }
            }
          }
          // 读不了的方向记号按种类数出来（统筹 2026-11-12 裁定、踏板 11-1 第一笔：原来踏板、<sound> 里的踏板、dolce 这类文字整个静默丢掉，「读不了的」计数是空的）
          {
            const names = c.name === "direction" ? kids(c, "direction-type").flatMap((dt) => kids(dt).map((e) => e.name)) : [];
            if (names.includes("words") && !wordsUsed) drop(_t("文字记号（如 dolce、rit.）"));
            for (const nm of new Set(names)) if (!DIR_READ.has(nm)) drop(DIR_LABEL[nm]?.() ?? _t("别的方向记号"));
          }
        } else if (c.name === "note") {
          if (kid(c, "grace")) { drop(_t("装饰音")); continue; }
          if (!kid(c, "chord")) { const real = !kid(c, "cue") && !kid(c, "rest") && !!kid(c, "pitch") && (childText(c, "voice") ?? "1") === (voice ?? childText(c, "voice") ?? "1") && !/^[nr]\d+-\d+$/.test(c.attrs.id ?? ""); if (!real) dropHarm(); }   // 和弦记号后面不是一个真的音的开头
          if (kid(c, "cue")) { drop(_t("提示音符")); continue; }
          const v = childText(c, "voice") ?? "1"; if (voice === null) voice = v;
          if (v !== voice) { drop(_t("同一声部里的第二条旋律")); continue; }
          if (kid(c, "chord")) {   // 叠音：并进前一个音（最高的当旋律线）
            const prevN = body[body.length - 1], pch = kid(c, "pitch");
            if (prevN && prevN.kind === "note" && prevN.pitch && pch) {
              const pp: Pitch = { step: (childText(pch, "step") ?? "C") as Pitch["step"], alter: Number(childText(pch, "alter") ?? "0"), octave: Number(childText(pch, "octave") ?? "4") };
              const ps = allPitches(prevN);
              if (!ps.some((q) => midiOf(q) === midiOf(pp))) { const w = withPitches(prevN, [...ps, pp]); prevN.pitch = w.pitch; if (w.chord) prevN.chord = w.chord; else delete prevN.chord; }
              addArts(prevN, c);   // 别家谱常给和弦里每个音都标演奏法：并到这个音上
              slurEvents(c, openSlurs); if (openSlurs.size) prevN.slur = true; else delete prevN.slur;
            } else drop(_t("叠音（前面没有能叠的音）"));
            continue;
          }
          headPhase = false;
          const dur = Math.round((Number(childText(c, "duration") ?? "0") * TPQ) / divisions);
          if (dur <= 0) continue;
          const idAttr = c.attrs.id, cont = idAttr ? /^([nr])(\d+)-\d+$/.exec(idAttr) : null;
          const prev = body[body.length - 1];
          if (cont && prev && (prev.kind === "note" || prev.kind === "rest") && prev.id === +cont[2] && (cont[1] === "n") === (prev.kind === "note")) { prev.dur += dur; if (prev.kind === "note") addArts(prev, c); continue; }   // 自家拆开的那几段并回去（呼吸在最后一段）
          const isRest = !!kid(c, "rest");
          const stf = childText(c, "staff"), staffOf = stf === "2" ? { staff: 2 as const } : stf === "1" ? { staff: 1 as const } : {};
          if (isRest) { mark({ kind: "rest", id: takeId(idAttr) ?? 0, dur, ...staffOf }); continue; }
          const p = kid(c, "pitch");
          if (!p) { drop(_t("没有音高的音（打击乐）")); continue; }
          const pitch: Pitch = { step: (childText(p, "step") ?? "C") as Pitch["step"], alter: Number(childText(p, "alter") ?? "0"), octave: Number(childText(p, "octave") ?? "4") };
          const tok: NoteTok = { kind: "note", id: takeId(idAttr) ?? 0, pitch: unwritten.has(idAttr ?? "") ? null : pitch, dur, lyric: null, ...staffOf };
          if (kids(c, "tie").some((t) => t.attrs.type === "stop")) tok.tie = true;
          addArts(tok, c);
          if (pendingHarm) { tok.harm = pendingHarm; pendingHarm = null; }
          slurEvents(c, openSlurs); if (openSlurs.size) tok.slur = true;
          const lyrics = kids(c, "lyric"), ly = lyrics.find((l) => (l.attrs.number ?? "1") === "1") ?? lyrics[0];
          if (lyrics.length > 1) drop(_t("第二段及以后的歌词"));
          if (ly) {
            const tx = kid(ly, "text");
            if (tx) {
              tok.lyric = kids(ly, "text").map((e) => text(e)).filter(Boolean).join(ELISION);   // <elision/> 隔开的几段 = 一个音上几个音节
              const syl = childText(ly, "syllabic"); if (syl === "begin" || syl === "middle") tok.hyph = true;
              // xml:lang 不读（统筹 2026-11-12 夜第三件）：自家写的是程序按唱的规矩算出来的，别家的也不照它唱（唱按段认，timeline.ts sungPlan）
            } else if (kid(ly, "extend")) tok.lyric = MELISMA_MARK;
          }
          mark(tok);
        } else if (c.name === "backup" || c.name === "forward") { dropHarm(); /* 第二条旋律的定位，跟着那些音一起不读 */ }
        else if (c.name === "harmony") readHarmony(c);
      }
      dropHarm();   // 小节尾还没挂上音的和弦记号
      const n = Number(m.attrs.number ?? mi + 1);
      if (rightRepeat || rightStyle || (manual ? manual.has(n) : mi < measures.length - 1)) body.push({ kind: "bar", id: 0, ...(rightRepeat ? { repeat: "end" as Repeat, ...(rightRepeat.times > 2 ? { times: rightRepeat.times } : {}) } : rightStyle ? { style: rightStyle } : {}) });
    });
    for (const [k, t] of body.entries()) if (t.kind === "note" && !t.chord?.length && t.art?.includes("arpeggio")) body[k] = withArt(t, "arpeggio", false);   // 单音上的琶音不认（v0.9.46：琶音只挂在和弦上）
    const tokens: Token[] = [{ kind: "key", id: 0, fifths: H.fifths, ...(H.minor ? { mode: "minor" as const } : {}) }, { kind: "time", id: 0, beats: H.beats, beatType: H.beatType }, { kind: "tempo", id: 0, bpm: H.bpm }, ...body];
    // 大谱表：文件里每个音都写了 <staff>；和「按音高自动」一样的不记（只留手动指定的），单谱表的一律不记
    if (info.staves === 2) { const auto = autoStaffs(tokens, 2); tokens.forEach((t, i) => { if ((t.kind === "note" || t.kind === "rest") && t.staff !== undefined) { const keep = t.kind === "note" ? t.staff !== auto[i] : t.staff !== staffOfTokens(tokens.map((x, j) => (j === i ? { ...x, staff: undefined } : x)) as Token[], 2)[i]; if (!keep) delete t.staff; } }); }
    else for (const t of tokens) if ((t.kind === "note" || t.kind === "rest") && t.staff !== undefined) delete t.staff;
    return { info, tokens, gotTempo: H.gotTempo, gotKey: H.gotKey, gotTime: H.gotTime };
  });
  // 速度：只有第一个声部的算数；别的声部没写的，谱头抄第一个的（数据里每条 track 都有三个谱头记号）
  const bpm0 = (parts[0].tokens[2] as { bpm: number }).bpm;
  for (const p of parts.slice(1)) if (!p.gotTempo) (p.tokens[2] as { bpm: number }).bpm = bpm0;
  let next = Math.max(0, ...usedIds) + 1;
  for (const p of parts) for (const t of p.tokens) if (!t.id) t.id = next++;
  const paper = readPaper(root);
  const credits = readCredits(root, title);
  const rights = kids(kid(root, "identification"), "rights").map((e) => text(e).trim()).filter(Boolean).join("\n");   // 别家谱可能有几条 <rights>：拼成一段
  return { title, movementTitle, ...(paper ? { paper } : {}), ...(credits ? { credits } : {}), ...(rights ? { rights } : {}), parts: parts.map(({ info, tokens }) => ({ info, tokens })), dropped,
    unwrittenHead: { tempo: !parts.some((p) => p.gotTempo), key: !(parts[0]?.gotKey ?? false), time: !(parts[0]?.gotTime ?? false) } };
}
