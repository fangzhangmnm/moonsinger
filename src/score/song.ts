// song.ts —— 一首歌 = 一串 token（音符 / 休止 / 小节线 / 记号：调号 · 拍号 · 速度）。created 2026-10-06 by Claude Opus 5.5
// 2026-10-07 UX-2 重写（grill 账本 §9¾，user 原话见账本）：
//   · 数据只存时长 + tie（「连着前一个音」）+ hyph（「这个词接到下一个音」）——单位、份数不进数据（user「不要hidden landmine，所以你说的份数可能就是编辑的立即存的，而不是音的属性？」）；
//   · 时间精度 = 每四分 1680 格（2⁴·3·5·7：三十二分、三 / 五 / 七连音都是整数；user「所以你是想离散时间精度…那么可以啊」）；
//   · 调号变化是 token，和小节线一样（user「显示的调号边界能不能也是一个记谱的token，和小节线一样」）；
//   · 选中 = 改，光标 = 写（user「智能识别，选中音符就是改，光标就是写 对」）：有选中就作用在选中上，没选中就作用在下一个要写的音上；
//   · 写的时候：长短 = 输入状态（三十二分…全音符六档，默认八分），「−」把刚写的音加一份它写入时的单位、跨小节线就新开一个 tie 着的音，
//     退格撤回「本次输入记录」的最后一笔；记录在离开写（选中、挪光标）时清空——写字头在，记录就在。
// 2026-10-07：调号 / 拍号 / 速度全是 token，没有全局设置（user「谱子的调号应该也是一个按了可以下拉的文本框。不是全局的，bpm也是，都是token」「这么说拍号也是」）。
//   一首歌开头固定三个记号（谱头）：光标进不去、删不掉，只能就地改；中途可以插，插的地方旁边已有同类记号就改它而不是再插一个。
// 编辑器状态是纯数据，所有命令是纯函数：旧状态 → 新状态。
// 2026-10-08 多声部多纸（0.5.0；user「首先就是不同的声部视图和出声应该分别可以solo和hide」「总谱式上下叠」「我以为纸就是曲段」）：
//   · 一首歌 = 按顺序的几张纸（纸 = 曲段）× 歌级的声部并集；每张纸上每个声部一串 token（开头三个谱头记号照旧）；某张纸没某声部 = 没那串。
//   · 编辑器的光标 / 选中落在**一条 track**（哪张纸 × 哪个声部 = EditorState.at）；所有写 / 改命令只碰那一条（tr(st) 取、withTrack 写回）。
//   · 纸内各声部按 tick 对齐（从纸的开头数；不按小节线对齐——小节线只是各自的记谱）；纸界 = 硬对齐点（短的补休止到最长的那条，契约 §6¾）。
//   · 速度 = 第一个声部的状态机（其余声部的速度记号只是跟着抄、不出声不画）。

import { _t } from "../i18n/index.ts";
import { type PaperKind, type Density, type PaperChoice, type Margins } from "./paper.ts";
import { latchDown, latchWrite, LATCH_OFF } from "../keyboard/latch.ts";   // 升降 Shift 的那条规则和 /2、渐到同一份（编辑状态机第 2 期，2026-10-15）
import { type Dir, type Pitch, type Step, HOME, placeDegree, stepBy, alterBy, octaveBy, transposeSemis, transposeInterval, keyInterval, midiOf, keySpell, keyAlter } from "./pitch.ts";
import { expandPaper } from "./repeats.ts";
import { lenShape, lenSteps, stepLen } from "./note-values.ts";   // 长短旋钮的档（只在函数里用：note-values.ts 也 import 这里，顶层谁都不拿对方的值算东西）
import type { GrooveStyle } from "./grooves.gen.ts";
/** 一种风格出声用的五样（16-4 D：score.json grooves 按值存；插风格记号的那一刻从现行预设抄，src/score/groove.ts withGrooveData）。名字不抄（显示照现行的表）。 */
export type GrooveData = Pick<GrooveStyle, "meters" | "phase" | "fallback" | "follow" | "swing">;   // 谱内反复（循环 import：repeats.ts 只在函数里用 song.ts 的东西，加载顺序无所谓）

/** 一个四分音符的 tick 数。 */
export const TPQ = 1680;
/** 第一版拍子单位 = 四分音符（x/4 拍号）。 */
export const BEAT = TPQ;
export const WHOLE = TPQ * 4;
/** 长短六档（plain 值）：三十二分 · 十六分 · 八分 · 四分 · 二分 · 全音符（user「长的话最多全音符同意，再有需求用连音」）。 */
/** 接下来写的长短默认 = 八分（user「默认可以是八分音符吗」）。长短旋钮上有哪几档 = note-values.ts lenSteps（跟光标处的拍号）。 */
export const DEFAULT_LEN = TPQ / 2;
/** 连音：n 个占 m 个的位置 → 每个 × m/n（三连 ×⅔、五连 ×⅘、六连 ×⅔（4 拍分 6）、七连 ×4/7）。 */
export const TUPLET: Record<number, [number, number]> = { 3: [2, 3], 5: [4, 5], 6: [4, 6], 7: [4, 7] };
/** 数据上的时值下限 / 上限（下限 = 三十二分七连音；上限 = 四个全音符，再长用连音线）。 */
export const MIN_DUR = (TPQ / 8) * 4 / 7;
export const MAX_DUR = WHOLE * 4;

/** lang = 这个音节唱哪种语言，**只在和自动认的不一样时才有**（持久化第 6 题：存档时每个音节都写明，编辑时自动认、认错了才改；规则见 score/lang.ts）。 */
export interface NoteTok { kind: "note"; id: number; pitch: Pitch | null; dur: number; lyric: string | null; hyph?: boolean; tie?: boolean; staff?: Staff; chord?: Pitch[]; art?: Art[]; slur?: boolean; inhale?: "soft" | "big"; harm?: ChordPin }
/** 人写明的和弦（v0.16.87；user 11-09 拍「输入法候选」= 点开挑一个读法，11-10「一同意」往歌里存、「三可以接」别人谱里的和弦记号）：
 *  根音 + 种类 + 最低音，挂在那个音上（音删了它就没了，撤销一起回来）。kind = 理论里的和弦种类 id（src/theory/western.ts 的表；"5" = 空五度）；
 *  bass 没有 = 和根音一样。级数不存（按这里的调号现算，换调号跟着变）；移调 / 转调跟着音一起挪。MusicXML 原生 <harmony>（紧挨在那个音前面）。
 *  音改了、挑的不再是这几个音认得出的读法 = 照样画（灰 + 「?」）、点开说一声，不自动删、不自动换（不替人判断）。 */
export interface ChordPin { root: { step: Step; alter: number }; kind: string; bass?: { step: Step; alter: number } }
/** 和弦名跟着音一起挪（移调 / 转调用；改单个音高不算移调，不挪）。 */
export function movePin(t: NoteTok, f: (p: Pitch) => Pitch): NoteTok {
  if (!t.harm) return t;
  const mv = (x: { step: Step; alter: number }) => { const q = f({ ...x, octave: 4 }); return { step: q.step, alter: q.alter }; };
  const { bass, ...h } = t.harm;
  return { ...t, harm: { ...h, root: mv(h.root), ...(bass ? { bass: mv(bass) } : {}) } };
}
/** 挑一个读法 / 改回自动（null）：那张纸那个声部第 index 个 token（得是音）。一步撤销。 */
export function setChordPin(st: EditorState, paperId: string, partId: string, index: number, pin: ChordPin | null): EditorState {
  const toks = st.song.papers.find((p) => p.id === paperId)?.tracks[partId], t = toks?.[index];
  if (!toks || t?.kind !== "note") return st;
  if (!pin && !t.harm) return st;
  const nt = toks.slice(); if (pin) nt[index] = { ...t, harm: pin }; else { const { harm: _h, ...rest } = t; nt[index] = rest; }
  return { ...st, song: withTrack(st.song, paperId, partId, nt) };
}   // staff = 大谱表里手动指定的上 / 下（没有 = 按音高自动）
//   inhale（2026-10-10，Claude Opus 5.5；user「wishlist里面还有吸气声，也一起支持下…但是不应该每个逗号都大喘气」→ AI 提「逗号默认静默、要出声的处处明写」，user「气声同意」）
//     = 这个音后面的呼吸（art 里的 breath）换气时听得见：soft = 轻吸、big = 深吸。只跟着 breath 有意义（去掉呼吸 = 一起去掉）；MusicXML <other-articulation>inhale / inhale-big。
//   slur（2026-10-08 连断，Claude Opus 5.5）= 连线：这个音连到下一个音（不留缝）；一串连着的 = 一条连线。MusicXML <slur type="start/stop"> 原生。
//     user「连和断，嗯就是我想的，能做吗」「连断 预设 都同意」：底色归演奏者（articulation.gapSec），谱上的连线只改局部。
//   swell（2026-10-08，Claude Opus 5.5；user「一个音里面的发展…要要我都要」）= 音内的力度起伏：< 越来越强、> 越来越弱（锯齿）、<> 鼓起来再落（messa di voce）；
//     音自己的事（和段落级的渐强渐弱记号是两层，可以叠）。存在 .moonsinger/score.json（MusicXML 里表达不了音内的发夹）。
//   chord（2026-10-08 polyphony）= 叠音：pitch 之外的音高，都比 pitch 低、从高到低；pitch = 最高的那个 = 旋律线（唱的人只读它：user「一个 Polyphony 换月读…应该是只读上面的旋律线」）。MusicXML = <chord/>。
export interface RestTok { kind: "rest"; id: number; dur: number; staff?: Staff }
/** style（v0.9.32）：double = 段落线 ‖（分段，不是两根小节线）；final = 终止线（user「嗯双小节线的语义不是两个小节线，同意你的归类」= 从「反复」菜单进）。和 repeat 不同时有。 */
export interface BarTok { kind: "bar"; id: number; repeat?: Repeat; times?: number; style?: "double" | "final" }   // repeat = 反复小节线（|: / :| / :|:）；times = :| 这一段一共放几遍（没写 = 2）
/** 谱内反复 / 跳转（2026-10-09 Opus 5.5；user「顺便一提谱内的循环和标准的dc这种是不是支持下也不难？…不然遇到弱起什么其实AAABBB不是很方便」
 *  「就是普通记谱软件支持的那种。这样，不超过sheet边界。等参考窗好了当小东西加」）：不跨纸；放的时候按这张纸最上面那位在场歌手那一行的结构展开（src/score/repeats.ts），
 *  别的声部按 tick 跟；MusicXML 原生（<repeat> / <ending> / segno / coda / D.C. / Fine）。 */
export type Repeat = "start" | "end" | "both";
/** ending = 房子（第几遍走这个括号，nums）；其余 = 跳转记号：segno / coda = 位置；fine / toCoda = 跳回来之后在这儿停 / 去 Coda；dc / ds = 在这儿跳回开头 / Segno（al Fine / al Coda = 跳回来之后在 Fine 停 / 在 To Coda 去 Coda）。 */
export type NavWhat = "ending" | "segno" | "coda" | "fine" | "toCoda" | "dc" | "dcFine" | "dcCoda" | "ds" | "dsFine" | "dsCoda";
export interface NavTok { kind: "nav"; id: number; what: NavWhat; nums?: number[] }
export const NAV_LABEL: Record<Exclude<NavWhat, "ending">, string> = { segno: "Segno", coda: "Coda", fine: "Fine", toCoda: "To Coda", dc: "D.C.", dcFine: "D.C. al Fine", dcCoda: "D.C. al Coda", ds: "D.S.", dsFine: "D.S. al Fine", dsCoda: "D.S. al Coda" };
/** 房子上写的字：[1] → 「1.」，[1, 2] → 「1. 2.」。 */
export const endingLabel = (nums: readonly number[] | undefined): string => (nums && nums.length ? nums.map((n) => `${n}.`).join(" ") : "1.");
/* 句号（2026-10-08 起的 PhraseTok，歌词行上的小灰「。」）v0.16.86 整个去掉：user 11-10「至少小灰符号存在于否不应该影响排版。以及这些符号我完全没办法删
 *  我建议是都不要？」「好，整个去掉」。它唯一的用处是给歌词往后填字当边界；老歌 score.json 里的 papers[].phrases 读的时候丢掉（project.ts），不再写。 */
/** mode = 小调（v0.16.83，user 11-09「在选调号的时候强制一起选。不过关系大小调对齐」）：只管和弦级数从 la 数；音、升降号、播放都不变。
 *  没有 = 大调（老歌全是）。MusicXML 原生 <key><mode>minor</mode>。凡是照抄调号的地方（新纸 / 新声部 / 移调 / 复制）一起带。 */
export interface KeyTok { kind: "key"; id: number; fifths: number; mode?: "minor" }
export interface TimeTok { kind: "time"; id: number; beats: number; beatType: number }
export interface TempoTok { kind: "tempo"; id: number; bpm: number }   // 每分钟几个四分音符
export type MarkTok = KeyTok | TimeTok | TempoTok;
/** 「修」的记号（2026-10-08 by Claude Opus 5.5；user「呼吸记号 跳音 / 力度这类修的记号进选区条」「flow 还是主旋律，修才管这些」→ 拍「挂在音上 + 选区条」「月读在那儿换气」）：
 *  演奏法 = 挂在音上（art，按 ARTS 的顺序、不重复）；MusicXML <notations><articulations> 原生——呼吸 = <breath-mark/>，挂在呼吸前的那个音上。
 *  出声：跳音 = 截短（候选的 articulation.staccatoGate）、重音 = 音头加 accentDb、保持 = 满长；呼吸 = 月读在下一个字前换一口气（唱法核心的「v」），乐器不受影响。 */
export type Swell = "<" | ">" | "<>";
export const SWELL_NAME: Record<Swell, string> = { "<": _t("音内渐强"), ">": _t("音内渐弱"), "<>": _t("音内鼓起") };
export type Art = "staccato" | "accent" | "marcato" | "sfz" | "fp" | "tenuto" | "breath" | "stress" | "unstress" | "ghost" | "whisper" | "swellUp" | "swellDown" | "swellBoth" | "arpeggio" | "roll";
   // roll = 滚奏（v0.16.64；符干上三道斜线 = 不定拍的颤音 / 滚奏；放的时候按演奏者的密度「每秒几下」敲满这个音，力度跟着当时的力度和渐强渐弱走；
   //   MusicXML <ornaments><tremolo type="single">3</tremolo>；user 11-07「标准滚奏记号 可以，但是要可以调整密度」、11-09「滚奏也许可以顺手做一下」）
   // arpeggio = 琶音（和弦左边一条竖的波浪线：从低到高依次奏出；v0.9.45，user「和弦的波浪线还是没有做，做一下，绿袖子要。这个是标准的记号吧」；MusicXML <arpeggiate/>）
   // swellUp / swellDown / swellBoth = 音内渐强 < / 音内渐弱 > / 音内鼓起 <>（v0.9.44 起归演奏法：user「音内渐强渐弱和鼓起应该属于演奏法，数据结构和逻辑上也应该，因为是跟着音符的」；
   //   原来是 NoteTok.swell。三个互斥（一个音一种起伏）、和音头那一组不互斥（fp + < 照旧）。文件不变：照旧存 score.json papers[].swells，不进 MusicXML）   // whisper = 气声（× 符头：这个字不唱音高；2026-10-10 Opus 5.5，user「x同意，做支持」）
   // marcato = 强音（^，比重音更重；MusicXML <strong-accent/>；2026-10-08 加）
//   stress = 次重音（比重音轻；MusicXML <stress/>）、unstress = 弱化（<unstress/>）、ghost = 幽灵音（括号符头，很轻；<notehead parentheses="yes">）——
//   2026-10-08 深夜 Opus 5.5，user「重音能不能有不同的阶梯（给一个比这个轻的次重音，想一下四拍子的强弱次强弱」「都做」「各种弱化也做」「音的强度只能有一种，但是可能有很多级」：
//   一个音的「强度」只有一个、有很多级：幽灵音 < 弱化 < （不写）< 次重音 < 重音 < 强音（= 超级重音，MusicXML 叫 strong-accent），突强 / 强后即弱是带力度形状的那两个。
//   sfz = 突强、fp = 强后即弱（2026-10-08，user「音头先冲一下，再回落…要，要，我都要」）：音头的力度形状，MusicXML <notations><dynamics>；
//   音头那一组（重音 / 强音 / sfz / fp）互斥——开一个就关掉别的（ATTACKS）。
export const ARTS: readonly Art[] = ["staccato", "accent", "marcato", "sfz", "fp", "tenuto", "breath", "stress", "unstress", "ghost", "whisper", "swellUp", "swellDown", "swellBoth", "arpeggio", "roll"];
export const ATTACKS: readonly Art[] = ["ghost", "unstress", "stress", "accent", "marcato", "sfz", "fp"];   // 一个音的强度只有一种（互斥）
export const ART_NAME: Record<Art, string> = { staccato: _t("跳音"), accent: _t("重音"), marcato: _t("强音"), sfz: _t("突强"), fp: _t("强后即弱"), tenuto: _t("保持"), breath: _t("呼吸"), stress: _t("次重音"), unstress: _t("弱化"), ghost: _t("幽灵音"), whisper: _t("气声"), swellUp: _t("音内渐强"), swellDown: _t("音内渐弱"), swellBoth: _t("音内鼓起"), arpeggio: _t("琶音") , roll: _t("滚奏") };
/** 音内的起伏这一组（互斥）：演奏法的值 ↔ 记号（< / > / <>，score.json 和画法用）。 */
export const SWELL_ART: Record<Swell, Art> = { "<": "swellUp", ">": "swellDown", "<>": "swellBoth" };
export const SWELL_ARTS: readonly Art[] = ["swellUp", "swellDown", "swellBoth"];
/** 这个音的音内起伏（没有 = undefined）。 */
export function swellOf(t: Token | undefined): Swell | undefined {
  if (t?.kind !== "note" || !t.art) return undefined;
  return t.art.includes("swellUp") ? "<" : t.art.includes("swellDown") ? ">" : t.art.includes("swellBoth") ? "<>" : undefined;
}
/** 力度 = 一个记号 token（不占时值，管到下一个力度为止；一首没写 = mf）。MusicXML <direction><dynamics>。出声 = 候选的 dynamicsDb（mf = 0 dB）。 */
export type Dyn = "ppp" | "pp" | "p" | "mp" | "mf" | "f" | "ff" | "fff";   // ppp / fff：v0.9.23（2026-10-10 user「wishlist: ppp fff，以及帮我科普这些和db的换算关系，然后应该向用户揭露，方便对比」）
export const DYNS: readonly Dyn[] = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff"];
export const DEFAULT_DYN: Dyn = "mf";
export interface DynTok { kind: "dyn"; id: number; value: Dyn; ramp?: true }   // ramp = 渐到：从这张纸里上一个力度记号那儿一路渐变到这里（关键帧的线性插值；2026-10-08 深夜 Opus 5.5，user「渐到 做」）
/** 渐强 / 渐弱（2026-10-08 改成记号，Claude Opus 5.5；user「所以<>是一个语义，就是从这一刻开始连续变到下一个强度/速度标记？」「大于小于号不用精确指定范围，而是读最近的pf」）：
 *  状态的过渡——从这儿起连续变到同一张纸里的下一个力度记号；中间又遇到一个渐强渐弱 = 这一段到那儿为止；都没有 = 走一档（演奏者的 wedgeStep），谱上灰字披露。 */
export interface HairpinTok { kind: "hairpin"; id: number; dir: "cresc" | "dim" }
/** 风格记号 = 拍子轻重（2026-10-08 深夜 Opus 5.5；user「先讨论清楚再做，不同的流派会不一样」→ 风格是一个像速度一样的文字记号、「只对当前sheet有用」「中间换同意」
 *  「点开之后可以设置具体的细节」「预设可以…做成数据驱动的」）：从这儿起到这张纸结尾（或下一个风格记号），每个音按它在小节里的位置轻一点 / 重一点
 *  （预设 = 音乐仓鼠的 grooves-vN.json，src/score/groove.ts）。整张纸一起听（写在哪一行都管全部歌手；同一时刻两行都写了 = 上面那行算）。
 *  style = 预设 id（"pop"…；"none" = 这儿起不加）；amount = 幅度（1 = 预设本身；不写 = 1）。不占时值、不占横向地方。MusicXML <direction><words id="groove.…">。 */
export interface GrooveTok { kind: "groove"; id: number; style: string; amount?: number; shift?: true }   // shift = 错开一小节（两小节一轮的风格：3-2 → 2-3；2026-10-09）
/** 谱号记号（v0.9.28；user 2026-10-10「谱号的显示模式跟着谱号而不是乐器」「默认自动同意」「加格式同意」）：从这儿起换谱号（只管画，音高数据不动）。
 *  声部自己的谱号（PartDef.clef，没有 = 自动）管每张纸开头；纸中间要换就插这个。MusicXML 原生 <attributes><clef>。 */
export interface ClefTok { kind: "clef"; id: number; clef: ClefName }
/** 八度线（v0.9.28；user「铃铛会很高。8va可以做了吗」）：从这儿起谱上画低（8va / 15ma）/ 高（8vb）几个八度，直到下一个八度线记号（shift 0 = 结束）；只管画。
 *  shift：1 = 8va（实际高八度）、2 = 15ma、−1 = 8vb、0 = 结束。MusicXML 原生 <octave-shift>。 */
export interface OttavaTok { kind: "ottava"; id: number; shift: -1 | 0 | 1 | 2; /** 自动画的（v0.9.37）：只在导出 MusicXML 时临时插进去（带 ms-auto id），谱里永远没有。 */ auto?: true }
/** 踏板记号（踏板 11-1，2026-11-12 Claude Opus 5.5（MoonSinger小弟）；设计 = ai-docs/20261112-pedals-and-ring-design.md）：不占时值，挂在后面那个音 / 休止上（能挂在一段最后）。
 *  which = 延音 / 持音 / 弱音；act = 踩下 / 抬起 / 换踏板（换 = 只有延音有：这一刻留着的音全松、接着踩着）。按声部、按纸算：每张纸开头三种都是抬着的，纸尾还踩着 = 纸尾抬起。
 *  11-1 只接延音（持音、弱音是 11-2）。 */
export type PedalKind = "sustain" | "sostenuto" | "soft";
/** 三种踏板（画的先后：延音最靠谱）。 */
export const PEDAL_KINDS: readonly PedalKind[] = ["sustain", "sostenuto", "soft"];
export interface PedalTok { kind: "pedal"; id: number; which: PedalKind; act: "down" | "up" | "change" }
export type Token = NoteTok | RestTok | BarTok | MarkTok | DynTok | HairpinTok | GrooveTok | NavTok | ClefTok | OttavaTok | PedalTok;
export type Timed = NoteTok | RestTok;
/** 一个记号的值（不带 id）。 */
export type MarkVal = Omit<KeyTok, "id"> | Omit<TimeTok, "id"> | Omit<TempoTok, "id">;

/** 「哼的字」：跟语言无关的五档，唱的时候按语言换字（lab-score.ts HUM_SYLLABLE）。o = 2026-10-07 加（user「GM不是还有一个ooo吗」「对，哦 / お」）。 */
export type Hum = "la" | "n" | "u" | "o" | "a";

/** 歌级的一个声部（谱上的一行；顺序 = 总谱从上到下）：role = 休息室角色 id（谁来演、叫什么），mic = 录音房麦克风 id。 */
/** 谱号 / 大谱表 / 自动八度线不在声部上了（v0.16.88，每一段自己选：PaperSeg.looks + 纸头的谱号记号；user 11-09「收到前面的per sheet而不是跟着歌手。只有shared staves有」）。 */
export interface PartDef { id: string; role: string; mic: string;
  /** 合租（v0.10.24）：挂在哪位（主人）的谱线上画（主人自己不能再是房客）。只管画：轨 / 乐器 / 混音台照旧各是各的（ai-docs/20261010-shared-staff-percussion-design.md §1）。 */
  host?: string;
  /** 文件里写着、但不成立的合租（主人不在 / 挂自己 / 主人也是房客；第 16 条，2026-11-12）：这一位照没有合租来画（运行时只看 host），名字下面标出来、人去改；
   *  存的时候照原样写回 host（不悄悄丢）。人在歌手牌里改了合租 = 这一项去掉。 */
  hostBroken?: string;
  /** 这条轨的和弦选项（谱面分家第三刀，score minor 5；读 / 改只走 src/score/song-view.ts）：没写 = auto（也认拆开弹的）；"stacked" = 只认叠在一起的。
   *  读文件（src/format/project.ts）：这两档以外的值，文件比这一版新 = 原样留着、存的时候照写；不比这一版新 = 读成 auto（2026-11-13 退役的第三档就走这一条）。
   *  老键 brokenChords 读的时候不理。 */
  chords?: string }   // clef = 这个声部的谱号（没有 = 高音；存 MusicXML <clef>）；staves = 2 → 大谱表（上高音下低音，clef 不看；MusicXML <staves>）
/** 谱号：高音 / 高音下加 8（吉他、男高音：实际低八度）/ 上加 8 / 上加 15（钟琴）/ 低音 / 低音下加 8（低音提琴、贝斯）。中音谱号不做（user「中音这个冷门没人用吧」）。 */
/** 六线谱 / 四线谱（v0.18.0；user 2026-11-29「支持一下六线谱 作为五线谱模式的一个谱号模式」「四和六是谱号，类似高音低音谱号」）：TAB6 = 六条线 = 标准吉他定弦，
 *  TAB4 = 四条线 = 标准贝斯定弦（定弦由谱号定，表 = src/score/tab.ts TAB_STRINGS）。音画成品位数字；只管画，音高数据不变。只能管一整段（纸头的谱号 / 自动），纸中间换进换出不支持（画灰）。 */
export type TabClef = "TAB6" | "TAB4";
export type ClefName = "G" | "G8vb" | "G8va" | "G15ma" | "F" | "F8vb" | TabClef;
/** 按音高画的那六个（自动挑谱号、纸中间换谱号只在这里面）。 */
export const PITCH_CLEFS: readonly ClefName[] = ["G", "G8vb", "G8va", "G15ma", "F", "F8vb"];
export const CLEFS: readonly ClefName[] = [...PITCH_CLEFS, "TAB6", "TAB4"];
export const isTabClef = (c: ClefName | null | undefined): c is TabClef => c === "TAB6" || c === "TAB4";
export type Clef = ClefName;
export type Staff = 1 | 2;
/** 大谱表的分界：中央 C 以下自动落到下谱表（音可以手动指定 staff 覆盖；user 2026-10-08「钢琴这种左右手要两个谱号」「musicxml原生支持那就不纠结了直接上」）。 */
export const SPLIT_MIDI = 60;
/** 一张纸 = 一个曲段：name = 曲段名（纸顶那一条，可空）；tracks = 声部 id → 这张纸上这个声部的 token 串（开头三个谱头记号）。 */
/** hidden = 不放（压平 / 播放 / 导出的压平件都跳过）；全部视图里折叠着、翻页能进去（user 2026-10-08）。 */
export interface PaperSeg { id: string; name: string; tracks: Record<string, Token[]>; hidden?: boolean;
  /** 这一段里各声部怎么画（v0.16.88；只存不是默认的）：grand = 手选了大谱表；autoOttava: false = 这一段不画自动八度线。手选的单个谱号 = 纸头的谱号记号（不在这里）。 */
  looks?: Record<string, PartLook> }
/** 一段 × 一个声部的画法（只存不是默认的；空 = 自动谱号 + 自动八度线开）。 */
export interface PartLook { grand?: true; autoOttava?: false }
/** 谱头面板里谱号那一格（v0.16.88）：自动 / 手选的一个谱号 / 大谱表。 */
export type ClefChoice = "auto" | "grand" | ClefName   // hidden = 不放（压平 / 播放 / 导出的压平件都跳过）；全部视图里折叠着、翻页能进去（user 2026-10-08）
export interface Song {
  /** 歌名（可不填；纸面最上面那一行，存档 = MusicXML <work-title>；user 2026-10-07「纸张的最上面加一个可选的歌名吧，未来也是文件名」）。 */
  title?: string;
  /** 纸张和版式的选择（第 17 条 17-1，score minor 13；存档 = score.json 同名的四个键，MusicXML <defaults> 只是写给别的软件看的）：
   *  每一项 = "default"（跟着软件）或这首歌选的值。"default" 现在等于什么、画的时候到底用哪一张纸，只问 src/look（lookOf(song).paper）；谱这一层不判断。
   *  paper = 纸（四种之一，或者按值带着的「其他」大小）；density = 舒适 / 紧凑；staffMm = 五线谱高（别家的谱带来的、或者以后人自己填的）；marginMm = 四边边距（别家的谱带来的）。整首歌一个。 */
  paper: Choice<PaperChoice>;
  density: Choice<Density>;
  staffMm: Choice<number>;
  marginMm: Choice<Margins>;
  /** 作者栏：一块纯文本、几行都行（作词作曲、演唱、月读的署名、声明…），纸上照写的显示（标题下面靠右）；可不填。
   *  不自动认「作词：」这类写法（user「你权衡一个plain multiline text vs自动识别（但是这样有hidden convention），你看一下怎么办」→ AI 选纯文本、所见即所得）。
   *  存档 = MusicXML <credit><credit-words>（印在页面上的字）。 */
  credits?: string;
  /** 这首歌自己（词 / 曲 / 编——用户写的那部分）的许可，一段文字，用户选或自己写；没有 = 没声明（不替用户选）。
   *  存档 = MusicXML <identification><rights>（标准位置，别的软件也认）；署名推演和 mp3 标签里排第一条（2026-10-08 by Claude Opus 5.5；user「你计算的时候别忘了用户自己写的那一部分，用户可以选」）。 */
  rights?: string;
  /** 编排：按什么顺序放哪几张纸（一行字：曲段名 / 序号、×N、括号、最后一个 [循环段]；src/score/arrange.ts）。没有 = 每张纸按顺序各放一遍。
   *  存档 = score.json 可选字段 arrangement（2026-10-08 深夜 Opus 5.5，user「a flat 编排 list 同意」「编排…就是总paper的顶上说一下…就是一行」）。 */
  arrangement: string;
  /** 歌词怎么排（v0.9.40；user 2026-10-10「先试下你说的两个歌词开关吧，approved」→「默认用修歌词的那个排版方式吧」）：没有 = 按节奏（默认：音的位置只看时值，
   *  歌词让路：借旁边的空 → 小一号 → 上下错开 → 还放不下画灰说「挤了」）；lyrics = 按歌词（长字把音推开，出版谱的老规矩）。存档 = score.json 可选字段 lyricFit（只写 "lyrics"）。 */
  lyricFit: string;
  /** 小节号（v0.9.42；user「小节号要，可以页面设置toggle，默认是每行开头有」）：没有 = 每行开头印；off = 不印。存档 = score.json 可选字段 barNumbers（只写 "off"）。 */
  barNumbers: string;
  // 音距（spacing）第 17 条 17-1 退役：v0.16.43 起没人读（音距跟着舒适 / 紧凑走）= 没有定义；老文件里写着的读到不理、不再写。
  /** 这首歌怎么看的几样（谱面分家第三刀起；17-1 起每一项多一个值 "default" = 跟着软件，"default" 现在等于什么只在 src/look）：
   *  notation = 谱种（不认识的原样留着）；chordTags = 和弦标级数；viewInC = 按 C 调看。存档 = score.json 同名的键。 */
  notation: string;
  chordTags: Choice<boolean>;
  /** 和弦辅助写成什么（score minor 14，施工单第 19 条）："degree" = 级数（V7、ii）/ "root" = 根音（G7、Am）/ "default" = 跟着软件（软件的默认 = 级数，设备上能记成习惯）。
   *  标不标照旧是 chordTags；这一项只管标的时候怎么写。比这一版新的文件里的不认识的值原样留着。 */
  chordTagStyle: string;
  viewInC: Choice<boolean>;
  /** 字母谱里中央 C 叫 C 几（score minor 6，7-B）；"default" = 跟着软件（17-1）。 */
  middleC: Choice<number>;
  /** 演奏法和表情显示不显示（score minor 8，7-G）；"default" = 跟着软件（17-1）。只管画：播放照写的来。 */
  expressions: Choice<boolean>;
  /** 谱上的字用哪种语言（score minor 10，施工单 12-4，2026-11-12；user「页面设置是不是也应该有一个语言，影响打印？」）："ui" = 跟着界面；"zh" / "en" = 界面语言里的一种；
   *  不认识的（更新的版本写的）原样留着、写回去，画的时候当跟着界面。只管软件自己生成、印出来的字（声部名是目录 / 预设里的乐器名时、简谱鼓的图例、「编排」、出声的换气「吸 / 深吸」）；
   *  歌词、歌名、作者栏、自己起的声部名不动。**必填**：没写的意思在进门那一处定一次（src/format/project.ts songViewFields：没写 = "ui"），新歌明着写 "ui"；运行时永远有值。读 / 改只走 src/score/song-view.ts。 */
  textLang: string;
  /** 这首歌的风格记号用到的那几种风格，每种出声用的五样（16-4 D，score minor 12；风格 id → GrooveData）。轻重、摇摆、跟多少、小菜单里的说明都只读这一份。
   *  插风格记号 / 换风格的那一刻从现行预设按值抄（withGrooveData，在文档的写入口规整里）；老歌没有 = 读文件的门口从现行预设补。
   *  记号指着的风格这里没有（现行预设里也没有）= 这个记号不起作用、画灰、小菜单里明说，不拿别的风格顶上。 */
  grooves?: Record<string, GrooveData>;
  parts: PartDef[];      // 声部并集（总谱从上到下的顺序）
  papers: PaperSeg[];    // 纸（曲段）的顺序表
}
/** 光标 / 选中落在哪条 track（哪张纸 × 哪个声部）。 */
export interface Focus { paper: string; part: string }
/** 沿 token 串扫的起点（调号 / 拍号 / 速度）：是不带谱头的片段的起点，不是歌的默认——完整的歌每条轨开头都写着这三样，走不到（契约 contract.ts 写了这一句；
 *  统筹 2026-11-13「v0.17.18 收」①②：tempoAt 那几处、lab-score / chain 里一段没有音时的 90 不动）。 */
export const DEFAULT_KEY = 0, DEFAULT_TIME = { beats: 4, beatType: 4 }, DEFAULT_BPM = 90;
/** 新建的谱头（C 大调 / 4/4 / ♩=90）：新歌、新纸、新声部开头写进去的三样，别家的谱没写时读的门口补的也是它（musicxml.ts，打开时说一句）。
 *  模板「谱的扩展」那一块的 head 就是这一个对象（template.ts 原样列出，不另抄）；数和上面扫描的起点是同一组。只给 headTokens 用（守卫 test/template.test.ts）。 */
export const NEW_SONG_HEAD: Readonly<{ fifths: number; minor: boolean; beats: number; beatType: number; bpm: number }> = Object.freeze({ fifths: DEFAULT_KEY, minor: false, beats: DEFAULT_TIME.beats, beatType: DEFAULT_TIME.beatType, bpm: DEFAULT_BPM });

/** 输入状态（不进数据）：写的时候下一个音长什么样。 */
export type Acc = -2 | -1 | 0 | 1 | 2;
export interface InputState {
  len: number;                        // 接下来写的长短（tick，不带连音；带附点的档 = 1.5 倍；档在 note-values.ts，v0.17.51 前存的是档的下标）
  tuplet: 0 | 3 | 5 | 6 | 7;          // 0 = 不连音；锁定式
  acc: Acc;                           // ♯ / ♭ Shift（pad 的升降键还能 𝄪 / 𝄫 = ±2）
  accMode: "off" | "once" | "lock";   // 点一下只管下一个音，连点两下锁住（user「double tap shift is "capslock"」）
  accAt: number;                      // 上一次点 Shift 的时刻（ms，判连点）
  inputFifths: number;                // 手动时的「1=」（pad / 电脑键盘的调），默认 C。10-07 起是「不跟谱上的调号」（user「把pad想成一个独立的medo式的输入设备，假设没有谱」「如果一个谱有好几个调怎么算」）；v0.16.9 起默认跟谱（inputAuto），拨过才用它
  inputScale: string;                 // pad 的调式（src/score/scales.ts 的 id），默认大调；只管 pad 上排哪些音（user「1=F能不能也做成两个的滚轮，右边可以换调性」）
  /** 「1=」跟谱（v0.16.9，user 11-07「键盘就有个自动模式。然后也有个手动覆盖模式…手动覆盖模式的时候，确实有个提示」）：true = 跟光标处的调号（按那个调号的大调排；
   *  一首歌几个调 = 光标走到哪跟到哪），inputFifths / inputScale 不看；false = 手动（拨过 1= 或调式就固定）。取代 10-07「把pad想成一个独立的medo式的输入设备，假设没有谱」。新歌默认 true。 */
  inputAuto: boolean;
}

/** 本次输入记录：退格撤回最后一笔（写字头在，记录就在）。 */
export type LogEntry =
  | { k: "ins"; id: number; unit: number; ate?: number }   // 写了一个音 / 休止（unit = 写入时的时长；ate = 吃掉了后面多少休止，撤回时原样放回去）
  | { k: "fill"; id: number; unit: number }         // 填了一个空音高的音（詞先）
  | { k: "ext"; id: number; by: number; ate?: number }      // 「−」加长（ate 同上）
  | { k: "tie"; id: number; unit: number };         // 「−」跨小节线新开的 tie 音

export interface EditorState {
  song: Song;
  at: Focus;                                        // 正在写 / 改的那条 track
  caret: number;                                    // 插入点 0..tokens.length（sel 为 null 时 = 写）
  sel: { from: number; to: number } | null;   // 选中范围 [from, to)（= 改）；正好一个音 / 休止 = 改这个音（singleSel）
  nextId: number;
  log: LogEntry[];
  input: InputState;
  /** 点的是声部末尾后面补齐的淡色小节（v0.10.6；user「点小节写这里好」「新轨在显示的时候自动补齐小节号。然后自动补的休止也是自动的淡色」）：
   *  光标在 track 尾巴，下一次写音 / 休止之前先补这么长的休止（tick；按小节切开）。点一下不改谱，写的那一刻才落进去；挪光标 / 选中 / 任何编辑都清掉。 */
  lead?: number;
  /** 选了好几行（v0.17.49，src/score/multi.ts；设计稿第六节）：几行 × 一段时间。只在运行时，不进文件、不进撤销；有它时 sel = null、光标在最上面那行这段时间的开头。
   *  只活一步：提交时新状态带的还是上一个状态那一个 = 收掉（document.ts commit）——只有整块的操作现做一个新的才留下来，别的任何改动（挪光标、点、写）自动退出。 */
  multi?: import("./multi.ts").MultiSel;
}

/** 一条 track 开头的三个谱头记号（id 从 id0 起连着编）：m 里没给的 = 新建的谱头（NEW_SONG_HEAD）。 */
export function headTokens(m: { fifths?: number; minor?: boolean; beats?: number; beatType?: number; bpm?: number } = {}, id0 = 1): Token[] {
  const H = NEW_SONG_HEAD, minor = m.minor ?? H.minor;
  return [
    { kind: "key", id: id0, fifths: m.fifths ?? H.fifths, ...(minor ? { mode: "minor" as const } : {}) },
    { kind: "time", id: id0 + 1, beats: m.beats ?? H.beats, beatType: m.beatType ?? H.beatType },
    { kind: "tempo", id: id0 + 2, bpm: m.bpm ?? H.bpm },
  ];
}
export const FIRST_PART = "P1", FIRST_PAPER = "p1";
/** 新歌：一张纸、一个声部（P1 → 角色 r1 → 麦克风 m1），哼的字默认「嗯」（user 2026-10-07「月读不是有啦嗯哦吗，默认嗯」）。 */
/** 一项显示设置的写法（第 17 条 17-1）：没选 = "default"（界面上叫「跟着软件」），选了 = 具体的值。"default" 现在等于什么只在 src/look 里定，谱这一层不判断它。 */
export type Choice<T> = "default" | T;
/** 歌级的显示设置（16-4 A3，score.json 同名键；17-1 起多了纸张和版式的四个键，音距退役）。arrangement 改声音（第 16 条那一侧），只是住在这一组里；textLang 的 "ui" 本身就是跟界面，不加 "default"。 */
export type SongLookKey = "arrangement" | "lyricFit" | "barNumbers" | "notation" | "chordTags" | "chordTagStyle" | "viewInC" | "middleC" | "expressions" | "textLang" | "paper" | "density" | "staffMm" | "marginMm";
/** 新建的歌写进去的歌级显示设置（16-4 A3；模板的「谱的扩展」那一块就是这一个对象——src/format/template.ts 原样列出，不另抄）。
 *  17-1 起：能跟着软件的每一项都是 "default"（第 17 条定下来的第 2 条）；编排空、谱上的字跟着界面。
 *  **只给构造函数用**（emptySong / songOf；守卫 test/template.test.ts：src/score 里这个名字只出现在这两个函数里）。读的一侧（src/look、排版、出声）照歌里写着的读，不碰它。 */
export const NEW_SONG_LOOK: Readonly<Pick<Song, SongLookKey>> = Object.freeze({ arrangement: "", lyricFit: "default", barNumbers: "default", notation: "default", chordTags: "default", chordTagStyle: "default", viewInC: "default", middleC: "default", expressions: "default", textLang: "ui",
  paper: "default", density: "default", staffMm: "default", marginMm: "default" });
export function emptySong(m: { fifths?: number; beats?: number; beatType?: number; bpm?: number } = {}): Song {
  return { ...NEW_SONG_LOOK, parts: [{ id: FIRST_PART, role: "r1", mic: "m1" }], papers: [{ id: FIRST_PAPER, name: "", tracks: { [FIRST_PART]: headTokens(m) } }] };   // 显示设置按新建的那一组明写（16-4 A3）
}
/** 单 track 的歌（测试 / 读别家单声部谱时顺手用）。 */
export function songOf(tokens: Token[], rest: Partial<Omit<Song, "parts" | "papers">> = {}): Song {
  return { ...NEW_SONG_LOOK, ...rest, parts: [{ id: FIRST_PART, role: "r1", mic: "m1" }], papers: [{ id: FIRST_PAPER, name: "", tracks: { [FIRST_PART]: tokens } }] };
}
export function initInput(): InputState { return { len: DEFAULT_LEN, tuplet: 0, acc: 0, accMode: "off", accAt: 0, inputFifths: 0, inputScale: "major", inputAuto: true }; }
/** 整首歌最大的 token id（新 id 从它后面编；所有纸、所有声部一起算，id 全歌唯一）。 */
export function maxId(song: Song): number { let m = 0; for (const p of song.papers) for (const ts of Object.values(p.tracks)) for (const t of ts) m = Math.max(m, t.id); return m; }
/** 第一条有内容的 track（第一张纸上第一个在场的声部）。 */
export function firstFocus(song: Song): Focus {
  const p = song.papers[0], part = song.parts.find((x) => p && p.tracks[x.id]) ?? song.parts[0];
  return { paper: p?.id ?? FIRST_PAPER, part: part?.id ?? FIRST_PART };
}
export function initState(song: Song = emptySong(), at: Focus = firstFocus(song)): EditorState {
  return { song, at, caret: trackOf(song, at.paper, at.part).length, sel: null, nextId: maxId(song) + 1, log: [], input: initInput() };
}
/** 某张纸上某声部的 token 串（没有这条 = 空）。 */
export function trackOf(song: Song, paper: string, part: string): Token[] { return song.papers.find((p) => p.id === paper)?.tracks[part] ?? []; }
/** 第一张纸上第一个声部的那条（单 track 的歌就是「那串 token」；测试 / 读别家谱用）。 */
export const firstTrack = (song: Song): Token[] => { const f = firstFocus(song); return trackOf(song, f.paper, f.part); };
/** 光标所在的那条 track。 */
export const tr = (st: EditorState): Token[] => trackOf(st.song, st.at.paper, st.at.part);
/** 把一条 track 换掉（纯函数）。 */
export function withTrack(song: Song, paper: string, part: string, tokens: Token[]): Song {
  return { ...song, papers: song.papers.map((p) => (p.id === paper ? { ...p, tracks: { ...p.tracks, [part]: tokens } } : p)) };
}
/** 换到另一条 track（点了别的谱行 / 别的纸）：清选中、清本次输入记录；caret 默认放到那条的末尾。 */
export function setFocus(st: EditorState, paper: string, part: string, caret?: number): EditorState {
  if (st.at.paper === paper && st.at.part === part && caret === undefined) return st;
  const toks = trackOf(st.song, paper, part);
  return { ...leave(st), at: { paper, part }, sel: null, caret: Math.max(headLen(toks), Math.min(toks.length, caret ?? toks.length)), lead: undefined };
}

export const isTimed = (t: Token): t is Timed => t.kind === "note" || t.kind === "rest";
export const isMark = (t: Token): t is MarkTok => t.kind === "key" || t.kind === "time" || t.kind === "tempo";
/** 谱头 = 开头连着的记号；光标最左只能到它后面。 */
export function headLen(tokens: Token[]): number { let n = 0; while (n < tokens.length && isMark(tokens[n])) n++; return n; }
export const isWriting = (st: EditorState): boolean => st.sel === null;

// ── 查询 ────────────────────────────────────────────────────────────────

/** 光标前最近的音符 / 休止（跳过小节线、调号）。 */
export function currentIndex(st: EditorState): number {
  for (let i = st.caret - 1; i >= 0; i--) if (isTimed(tr(st)[i])) return i;
  return -1;
}
/** 下标 i 之前最近一个有音高的音（就近规则的参照）。 */
export function prevPitch(tokens: Token[], i: number): Pitch | null {
  for (let j = i - 1; j >= 0; j--) { const t = tokens[j]; if (t.kind === "note" && t.pitch) return t.pitch; }
  return null;
}
/** 空音高的音：显示和播放时沿用前一个有音高的音，什么都没有就是 HOME。 */
export function effectivePitch(tokens: Token[], i: number): Pitch {
  const t = tokens[i];
  if (t.kind === "note" && t.pitch) return t.pitch;
  return prevPitch(tokens, i) ?? HOME;
}
// ── 叠音（polyphony，2026-10-08；user「同时按同意」「叠 = 又一个 shift lock 键…开的时候就往前一个音上面叠，然后是 xor 的叠（但是不会删最后一个音）」） ──
/** 这个音上的全部音高（最高的在前 = pitch）；没音高 = []。 */
export const allPitches = (t: NoteTok): Pitch[] => (t.pitch ? [t.pitch, ...(t.chord ?? [])] : []);
/** 一组音高 → 规范形：按 midi 从高到低、同 midi 去重；最高的 = pitch，其余 = chord（只有一个 = 不带 chord）。 */
export function withPitches(t: NoteTok, ps: Pitch[]): NoteTok {
  const seen = new Set<number>(), sorted = [...ps].sort((a, b) => midiOf(b) - midiOf(a)).filter((p) => { const m = midiOf(p); if (seen.has(m)) return false; seen.add(m); return true; });
  const { chord: _chord, ...rest } = t; void _chord;
  if (!sorted.length) return noArp({ ...rest, pitch: null });
  return sorted.length > 1 ? { ...rest, pitch: sorted[0], chord: sorted.slice(1) } : noArp({ ...rest, pitch: sorted[0] });
}
/** 琶音只挂在和弦上（v0.9.46；user「只有和弦才有，变成单音时自动丢，对吧？」）：变成单音 = 去掉。改音高都走 withPitches，在这里一处收。 */
function noArp(t: NoteTok): NoteTok {
  if (!t.art?.includes("arpeggio")) return t;
  const art = t.art.filter((a) => a !== "arpeggio"); if (art.length) return { ...t, art };
  const { art: _a, ...rest } = t; return rest;
}
/** 叠 / 拿掉一个音高（XOR；最后一个永远留着）。 */
export function toggleChordPitch(st: EditorState, i: number, p: Pitch): EditorState {
  const t = tr(st)[i]; if (!t || t.kind !== "note" || !t.pitch) return st;
  const ps = allPitches(t), m = midiOf(p), has = ps.some((q) => midiOf(q) === m);
  if (has && ps.length <= 1) return st;
  const nt = tr(st).slice(); nt[i] = withPitches(t, has ? ps.filter((q) => midiOf(q) !== m) : [...ps, p]);
  return next(st, nt);
}
/** pad 的「叠」：往前一个音（有选中 = 选中的第一个音）上叠（挂着的升降一样用掉）。 */
/** 电脑键盘 Shift+1–7 = 叠一级上去（2026-10-10 user「shift旧的功能不要，shift用来叠音输入和弦，以及pc上面叠功能找不到了」）：
 *  叠到哪个音 = 同 stackPitch（有选区 = 写字头前那个 / 选区第一个音；没有 = 光标前那个音）；音高 = 这一级离那个音现有的几个音里最近的那个的位置（一样近取上面），
 *  所以 C → Shift+3 = E（上面）、G → Shift+3 = E（下面）、C E → Shift+5 = G。已经有这个音 = 去掉（XOR，同 pad「叠」）。 */
export function stackDegree(st: EditorState, degree: number): EditorState {
  const toks = tr(st), one = singleSel(st), i = st.sel ? (one >= 0 ? one : firstNoteIn(st)) : currentIndex(st);
  const t = i >= 0 ? toks[i] : undefined;
  if (t?.kind !== "note" || !t.pitch) return st;
  let best: Pitch | null = null, bestD = Infinity;
  for (const ref of [t.pitch, ...(t.chord ?? [])]) {
    const c = placeDegree(degree, inputKey(st), ref, "near"), d = Math.abs(midiOf(c) - midiOf(ref));
    if (d < bestD || (d === bestD && best && midiOf(c) > midiOf(best))) { best = c; bestD = d; }
  }
  return best ? stackPitch(st, best) : st;
}
export function stackPitch(st: EditorState, pitch0: Pitch): EditorState {
  const input = consumeAcc(st.input);
  if (singleSel(st) >= 0) return writePitch(st, pitch0);   // 只选了一个 = 改这个音（XOR，最后一个拿掉 = 休止）
  if (st.sel) {   // 选了好几个 = 叠到选区里第一个音上（键盘只管打谱，整组的操作在选区条里）
    const i = firstNoteIn(st);
    if (i < 0 || tr(st)[i].kind !== "note") return { ...st, input };
    return toggleChordPitch({ ...st, input }, i, keySpell(applyAcc(pitch0, st.input), keyAt(tr(st), i)));
  }
  const i = currentIndex(st);
  if (i < 0 || tr(st)[i].kind !== "note") return { ...st, input };
  const pitch = keySpell(applyAcc(pitch0, st.input), keyAt(tr(st), i));   // 按谱上的调号简化拼写（同 writePitch）
  return toggleChordPitch({ ...st, input }, i, pitch);
}
/** 只有这一张纸的歌（本段视图的播放范围；user 2026-10-08「为什么在本段视图下播放还是播放全部了？」）。 */
/** 只要这一张纸（「本段」放 / 导出这一段）。点名要它 = 隐藏的也放（user 2026-10-08「隐藏的歌段在solo预览的时候还是应该可以放的」）：隐藏只管整首放 / 压平件跳过它。 */
export const songOnlyPaper = (song: Song, paperId: string): Song => { const rest = { ...song, arrangement: "" }; return { ...rest, papers: song.papers.filter((p) => p.id === paperId).map(({ hidden: _h, ...p }) => p) }; };   // 本段 = 只这一张，编排不管

/** 下标 i 处（i 之前最近的那个记号）生效的调号 / 拍号 / 速度（一条 track 内）。 */
export function keyAt(tokens: Token[], i: number): number {
  let f = DEFAULT_KEY;
  for (let j = 0; j < i && j < tokens.length; j++) { const t = tokens[j]; if (t.kind === "key") f = t.fifths; }
  return f;
}
/** 下标 i 处生效的调号写不写着「小调」。 */
export function keyMinorAt(tokens: Token[], i: number): boolean {
  let m = false;
  for (let j = 0; j < i && j < tokens.length; j++) { const t = tokens[j]; if (t.kind === "key") m = t.mode === "minor"; }
  return m;
}
export function timeAt(tokens: Token[], i: number): { beats: number; beatType: number } {
  let v = DEFAULT_TIME;
  for (let j = 0; j < i && j < tokens.length; j++) { const t = tokens[j]; if (t.kind === "time") v = t; }
  return { beats: v.beats, beatType: v.beatType };
}
export function tempoAt(tokens: Token[], i: number): number {
  let v = DEFAULT_BPM;
  for (let j = 0; j < i && j < tokens.length; j++) { const t = tokens[j]; if (t.kind === "tempo") v = t.bpm; }
  return v;
}
/** 速度的「语义」：数据只存 bpm（绝对的那个数），词按 bpm 落在哪一档推出来，谱上画「词 ♩ = 数」
 *  （user「速度记号可以用语义+数字吗。绝对零度。」）。typical = 候选里点这个词时给的 bpm；档的边界是常见范围取的整数。 */
export const TEMPO_WORDS: { from: number; it: string; zh: string; typical: number }[] = [
  { from: 0, it: "Largo", zh: _t("广板"), typical: 50 },
  { from: 60, it: "Larghetto", zh: _t("小广板"), typical: 63 },
  { from: 66, it: "Adagio", zh: _t("柔板"), typical: 70 },
  { from: 76, it: "Andante", zh: _t("行板"), typical: 88 },
  { from: 100, it: "Moderato", zh: _t("中板"), typical: 108 },
  { from: 112, it: "Allegretto", zh: _t("小快板"), typical: 116 },
  { from: 120, it: "Allegro", zh: _t("快板"), typical: 132 },
  { from: 156, it: "Vivace", zh: _t("活板"), typical: 160 },
  { from: 176, it: "Presto", zh: _t("急板"), typical: 184 },
  { from: 200, it: "Prestissimo", zh: _t("最急板"), typical: 208 },
];
/** 速度能写多少（♩ = 每分钟几个四分音符）：打字和速度框的滚轮同一个范围（user 2026-10-07「typing到400的话wheel也到400或者都300…反正对齐一点」）。
 *  上限 400：2/2 的快歌「二分音符 = 160」在这里是 ♩ = 320，bebop / 速核也过 300；唱歌本身用不到这么快，但没有技术理由卡。 */
export const TEMPO_MIN = 20, TEMPO_MAX = 400;
export function tempoWord(bpm: number): { it: string; zh: string } {
  let w = TEMPO_WORDS[0];
  for (const x of TEMPO_WORDS) if (bpm >= x.from) w = x;
  return w;
}
/** 一拍多少 tick（符杠按拍分组用）：x/2 x/4 x/8 = 那个音符；3/8 6/8 9/8 12/8 这类复拍子 = 附点四分（三个八分连成一组）。
 *  v0.16.6 修：原来是「大于 3」，3/8 被漏掉 = 每个八分各一拍、三个不连（标准写法是一小节三个八分连成一组）；user 11-07「六八拍的支持能帮我补上去吗」核出来的。 */
export function beatTicks(beats: number, beatType: number): number {
  return beatType === 8 && beats >= 3 && beats % 3 === 0 ? (WHOLE * 3) / 8 : WHOLE / beatType;
}
/** 写的时候「1=」：跟谱 = 光标处的调号；手动 = 拨的那个（v0.16.9；原来这行注释写着「手动设过的，否则跟光标处的调号」但代码一直只有手动）。 */
export const inputKey = (st: EditorState): number => (st.input.inputAuto ? keyAt(tr(st), st.sel ? st.sel.from : st.caret) : st.input.inputFifths);
/** pad 的调式：跟谱 = 大调（调号只记了几个升降号，不知道是哪个调式）；手动 = 选的那个。 */
export const inputScaleOf = (st: EditorState): string => (st.input.inputAuto ? "major" : st.input.inputScale);
/** 下一个要写的音的时长 = 当前档 ×（连音比例）。 */
export function unitDur(input: InputState): number {
  const plain = input.len;
  if (!input.tuplet) return plain;
  const [m, n] = TUPLET[input.tuplet];
  return (plain * m) / n;
}
const indexOfId = (tokens: Token[], id: number) => tokens.findIndex((t) => t.id === id);

// ── 小工具 ──────────────────────────────────────────────────────────────

function next(st: EditorState, tokens: Token[], patch: Partial<EditorState> = {}): EditorState {
  const caret = Math.max(headLen(tokens), Math.min(tokens.length, patch.caret ?? st.caret));
  return { ...st, ...patch, song: withTrack(st.song, st.at.paper, st.at.part, tokens), caret, lead: patch.lead };
}
/** 挪光标 / 选中 = 离开「本次输入」，记录清空。 */
const leave = (st: EditorState): EditorState => (st.log.length ? { ...st, log: [] } : st);
const validDur = (d: number) => Number.isInteger(d) && d >= MIN_DUR && d <= MAX_DUR;

/** 只响不写（即兴）的那个音：带上挂着的 ♯ / ♭，「只管下一个音」的那一次照样用掉（user「升降号为什么对preview没用，也没有ui上面的反应」）。 */
export function soundingPitch(st: EditorState, p: Pitch): { pitch: Pitch; st: EditorState } {
  if (!st.input.acc) return { pitch: p, st };
  return { pitch: applyAcc(p, st.input), st: { ...st, input: consumeAcc(st.input) } };
}
/** 用掉一次 Shift：一次性的用完就关，锁定的留着。 */
function consumeAcc(input: InputState): InputState { const l = latchWrite({ ...LATCH_OFF, mode: input.accMode, at: input.accAt, left: 1 }); return l.mode === input.accMode ? input : { ...input, acc: l.mode === "off" ? 0 : input.acc, accMode: l.mode }; }
function applyAcc(p: Pitch, input: InputState): Pitch { return input.acc ? alterBy(p, input.acc) : p; }

/** 写的时候：光标后（跳过小节线、记号）第一个是空音高的音符，就填它而不是插（詞先）。 */
function fillTarget(st: EditorState): number {
  for (let i = st.caret; i < tr(st).length; i++) {
    const t = tr(st)[i];
    if (!isTimed(t)) continue;   // 不占时值的一律跳过（原来逐个列了除踏板以外的全部种类，2026-11-12 踏板漏了一回：新种类不该每次都来这里补）
    return t.kind === "note" && t.pitch === null ? i : -1;
  }
  return -1;
}

// ── 写（光标） ──────────────────────────────────────────────────────────

/** 写一个音（给定音高：pad / 指针）（v0.10.5，ai-docs/20261010-keyboard-selection-rules.md）：
 *  · 光标 = 写音默认覆盖休止（overwriteInsert：光标后紧挨着的休止先吃，不够才推后面的）；
 *  · 只选了一个音 / 休止 = 改这个音（XOR：叠上 / 拿掉，最后一个拿掉 = 一样长的休止，休止上按 = 变回音；mono = 单声乐器的声部，换音高不叠）；
 *  · 选了好几个 = 替换整段（选中的全变休止、收成开头的光标，再按覆盖休止写；新音接过原来第一个音的歌词）。
 *  raw = 音高已经带好了 ♯ / ♭（叠音判据「观望」后补写的那一下：按下时就算过一次 Shift 了），不再套、不再用掉 Shift。 */
export function writePitch(st: EditorState, pitch0: Pitch, raw = false, mono = false): EditorState {
  const one = singleSel(st);
  if (one >= 0) return xorSingle(st, one, keySpell(raw ? pitch0 : applyAcc(pitch0, st.input), keyAt(tr(st), one)), raw ? st.input : consumeAcc(st.input), mono);
  if (st.sel) { const n = fillSel({ ...st, input: raw ? st.input : consumeAcc(st.input) }, { kind: "note", pitch: keySpell(raw ? pitch0 : applyAcc(pitch0, st.input), keyAt(tr(st), st.sel.from)) }); return n; }   // 选了好几个 = 换成一个一样长的音，接着改它
  if (st.lead) st = materializeLead(st);   // 点的是后面补齐的淡色小节：先把前面空着的落成休止
  const f = fillTarget(st), at = f >= 0 ? f : st.caret;
  // 按谱上的调号简化拼写：pad 的「1=」是它自己的（user「把pad想成一个独立的medo式的输入设备」），音落进谱时调内的音用谱上调号的写法——
  //   pad 1=C 按 ♭ 写的 A♭ 在五个升号的调里 = G♯（user 2026-10-08「升降号的歧义导致的没有自动简化怎么办」）；调外音照 pad 写的
  const pitch = keySpell(raw ? pitch0 : applyAcc(pitch0, st.input), keyAt(tr(st), at)), input = raw ? st.input : consumeAcc(st.input);
  if (f >= 0) {
    const t = tr(st)[f] as NoteTok, tokens = tr(st).slice(); tokens[f] = { ...t, pitch };
    return next(st, tokens, { caret: f + 1, input, log: [...st.log, { k: "fill", id: t.id, unit: t.dur }] });
  }
  const dur = unitDur(st.input), id = st.nextId, o = overwriteInsert(tr(st), st.caret, { kind: "note", id, pitch, dur, lyric: null });
  return next(st, o.tokens, { caret: o.at + 1, nextId: id + 1, input, log: [...st.log, { k: "ins", id, unit: dur, ...(o.ate ? { ate: o.ate } : {}) }] });
}

/** 写一个音：调里第几级 + 方向（键盘数字 / QWERTYU / Shift；pad 也能走这里）。参照 = 落点前最近一个有音高的音。 */
export function writeDegree(st: EditorState, degree: number, dir: Dir, mono = false): EditorState {
  const one = singleSel(st);
  if (one >= 0) {   // 改这个音：参照 = 它自己的几个音里离这一级最近的那个（同 Shift+级数 叠）；休止 = 前面那个音
    const t = tr(st)[one], refs = t.kind === "note" && t.pitch ? allPitches(t) : [prevPitch(tr(st), one)];
    let best: Pitch | null = null, bestD = Infinity;
    for (const ref of refs) { const c = placeDegree(degree, inputKey(st), ref, ref ? "near" : dir), d = ref ? Math.abs(midiOf(c) - midiOf(ref)) : 0; if (d < bestD || (d === bestD && best && midiOf(c) > midiOf(best))) { best = c; bestD = d; } }
    return best ? writePitch(st, best, false, mono) : st;
  }
  let at: number;
  if (st.sel) at = st.sel.from;   // 选了好几个：参照 = 选区前面那个音
  else { const f = fillTarget(st); at = f >= 0 ? f : st.caret; }
  if (at < 0) return st;
  return writePitch(st, placeDegree(degree, inputKey(st), prevPitch(tr(st), at), dir), false, mono);
}

export function writeRest(st: EditorState): EditorState {
  const one = singleSel(st);
  if (one >= 0) { const t = tr(st)[one]; if (t.kind !== "note") return st; const nt = tr(st).slice(); nt[one] = { kind: "rest", id: t.id, dur: t.dur }; dropTieAfter(nt, one); return next(st, nt); }   // 改这个音：变成一样长的休止
  if (st.sel) return fillSel(st, { kind: "rest" });   // 选了好几个 = 换成一样长的休止
  if (st.lead) st = materializeLead(st);
  // 光标处打休止（v0.10.40）：和写音同一个 overwriteInsert——光标后面（跳过不占时值的记号）紧挨着休止 = 只往前走、吃掉那么长的休止（拆开，后面不挪；不够的那截才推）；
  //   后面是音 = 插进去、后面的往后推（v0.10.19 user「type 0: push forward」管的是这种）。user「光标后面是休止时，写休止只往前走、吃掉那么长的休止（不往后推）；
  //   后面是音则照旧插入。这样在已经乱了的小节里也能数到第几拍再写。对」。⌫ 撤回 = 吃掉的放回去（同写音）。
  const dur = unitDur(st.input), id = st.nextId, o = overwriteInsert(tr(st), st.caret, { kind: "rest", id, dur } as Timed);
  return next(st, o.tokens, { caret: o.at + 1, nextId: id + 1, log: [...st.log, { k: "ins", id, unit: dur, ...(o.ate ? { ate: o.ate } : {}) }] });
}

// ── 写音覆盖休止 / 选区输入 / 改一个音（v0.10.5，ai-docs/20261010-keyboard-selection-rules.md） ──────────────────────────────
// user 2026-10-10「要不要输入会默认覆盖休止空间？…只有没有休止空间时才会推后面的。然后只在选区里面改的功能不要了，选择的时候输入音符变成替换旧的，剩下的空间变成休止。选区变成光标」
//   「选中单音的时候…可以xor到保留时长的休止符…叠这个字就用来选中上个，然后你也可以调时长」→ AI 提议 → user「同意」。

/** 只选了一个音 / 休止（= 改这个音）：它的下标；不是 = -1。选区里不占时值的记号不算。 */
export function singleSel(st: EditorState): number {
  if (!st.sel) return -1;
  let k = -1; const tk = tr(st);
  for (let i = st.sel.from; i < st.sel.to; i++) if (isTimed(tk[i])) { if (k >= 0) return -1; k = i; }
  return k;
}
/** 收起「只选了一个」= 光标到它后面接着写。「叠」键再按一下、再点一下已经选中的这一个（v0.17.54）都走这一处。没选 = 原样。 */
export function releaseSingle(st: EditorState): EditorState { return st.sel ? setCaret(st, st.sel.to) : st; }
/** 轻点一个音 / 休止（下标 i）之后，编辑状态落到哪（v0.17.54，设计稿 ai-docs/20261113-selection-rules-design.md 第五节「乙」；
 *  user 2026-11-13「点一下音再按音键，是接着写，还是改它本身 应该是改吧」）：
 *  · selects（乙）：已经「只选了它这一个」= 收成它后面的光标（releaseSingle，同「叠」键再按）；否则 = 选中它这一个（之后按键照「只选了一个」那一列 = 改它）。
 *  · !selects（甲，v0.17.53 及以前）：光标到它后面。退回甲 = src/ui/press-rules.ts 的 TAP_SELECTS 改成 false，这里不动。 */
export function tapTimed(st: EditorState, i: number, selects: boolean): EditorState {
  if (!selects) return setCaret(st, i + 1);
  return singleSel(st) === i ? releaseSingle(st) : select(st, i, i + 1);
}
/** 从 i 起吃掉紧挨着的休止，最多 need 那么长。只吃休止：碰到音 / 人插的「|」就停；中间不占时值的记号原样留着（keep，按原来的顺序）。
 *  吃一半的休止留下剩的那截（也在 keep 里）；剩的那截不是合法时值 = 这个休止不吃。end = 吃到哪（不含）。 */
function eatRests(tk: Token[], i: number, need: number): { got: number; end: number; keep: Token[] } {
  let got = 0, j = i, end = i, kept = 0; const keep: Token[] = [];
  while (j < tk.length && got < need) {
    const t = tk[j];
    if (t.kind === "bar" || t.kind === "note") break;
    if (t.kind !== "rest") { keep.push(t); j++; continue; }
    const left = t.dur - (need - got);
    if (left > 0) { if (!validDur(left)) break; keep.push({ ...t, dur: left }); got = need; end = j + 1; kept = keep.length; break; }
    got += t.dur; j++; end = j; kept = keep.length;
  }
  return { got, end, keep: keep.slice(0, kept) };
}
/** 曲级记号（力度字 / 渐强渐弱 / 风格）跟着它后面那个音（复制、清记号都这么算）。 */
/** 挂在后面那个音上的记号（力度 / 渐强渐弱 / 风格 / 踏板）：它们记在音的前面、管的是那个音起。一处定义——空纸写音落在它们后面、插小节线让到它们后面、
 *  复制带上第一个音身上的、符号退格先删、清掉曲级记号、打开时理顺纸头那一串，都按这一份（2026-11-12 踏板加进来时，四处各抄一份的漏了一处）。 */
export const isPhraseMark = (t: Token | undefined): boolean => !!t && (t.kind === "dyn" || t.kind === "hairpin" || t.kind === "groove" || t.kind === "pedal");
/** 光标处放进一个有时值的 token（写音默认覆盖休止）：光标后（跳过不占时值的记号）紧挨着的是休止 = 放在那些记号后面、吃掉 tok.dur 那么长的休止，
 *  不够的那截才把后面的往后推；后面不是休止 = 照旧插在光标处（全推）。at = 新 token 的下标；ate = 吃了多少休止。 */
function overwriteInsert(tk: Token[], caret: number, tok: Timed): { tokens: Token[]; at: number; ate: number } {
  // 纸上还没有音 / 休止（光标前面只有谱头和记号）+ 光标后面紧挨着曲级记号（纸头强制的力度…）= 写在它们后面：那个力度是给第一个音的。
  //   不然写在它前面 = 第一个音前面没力度 → 又补一个（v0.10.41；user「为什么空文档打字的时候会有两个mf?」「删了一个还有一个」「然后一打字又duplicate了」）
  if (!tk.slice(headLen(tk), caret).some(isTimed)) while (caret < tk.length && isPhraseMark(tk[caret])) caret++;
  let i = caret; while (i < tk.length && !isTimed(tk[i]) && tk[i].kind !== "bar") i++;
  const e = tk[i]?.kind === "rest" ? eatRests(tk, i, tok.dur) : null;
  if (!e || !e.got) { const nt = tk.slice(); nt.splice(caret, 0, tok); return { tokens: nt, at: caret, ate: 0 }; }
  return { tokens: [...tk.slice(0, i), tok, ...e.keep, ...tk.slice(e.end)], at: i, ate: e.got };
}
/** i 后面那个有时值的是连着 i 的音（连音线）、i 不再是那个音了 = 断开（原地改 nt）。 */
function dropTieAfter(nt: Token[], i: number): void {
  for (let j = i + 1; j < nt.length; j++) { const t = nt[j]; if (!isTimed(t)) continue; if (t.kind === "note" && t.tie) { const { tie: _t, ...rest } = t; void _t; nt[j] = rest as Token; } return; }
}
/** 选了好几个时：按音键 = 整段换成一个一样长的音、⌫ / 休止键 = 一样长的休止，然后选中它（= 改这个音：接着按音键叠、— / ⌫ 长短一步）。
 *  后面的东西一个 tick 都不挪（v0.10.7；user「我知道多选怎么办了：如果是退格就替换成等长的休止，不然的话就是替换成等长的单音。然后接下来就变成单音选择模式了」）。
 *  人插的「|」照旧挡着：跨了小节线 = 每段一个，音用连音线连起来；段里不占时值的记号留着（段头的在新音前面，中间的挪到新音后面）。
 *  新音接过原来第一个音的歌词（只改音高时歌词不丢，10-08 替换模式留下的规矩）。一段太长（超过最长时值）= 不动。 */
function fillSel(st: EditorState, what: { kind: "note"; pitch: Pitch } | { kind: "rest" }): EditorState {
  const sel = st.sel!, tk = tr(st), out: Token[] = [];
  let id = st.nextId, first = -1, inherit: { lyric: string; hyph?: boolean } | null = null, sawTimed = false;
  let seg = 0, lead: Token[] = [], mid: Token[] = [];
  const flush = (): boolean => {
    if (seg <= 0) { out.push(...lead, ...mid); lead = []; mid = []; return true; }
    if (!validDur(seg)) return false;
    const tie = what.kind === "note" && first >= 0;
    const tok = (what.kind === "note" ? { kind: "note", id: id++, pitch: what.pitch, dur: seg, lyric: first < 0 ? inherit?.lyric ?? null : null, ...(first < 0 && inherit?.hyph ? { hyph: true } : {}), ...(tie ? { tie: true } : {}) } : { kind: "rest", id: id++, dur: seg }) as Token;
    out.push(...lead); if (first < 0) first = sel.from + out.length; out.push(tok, ...mid);
    seg = 0; lead = []; mid = []; return true;
  };
  for (let i = sel.from; i < sel.to; i++) {
    const t = tk[i];
    if (t.kind === "bar") { if (!flush()) return st; out.push(t); continue; }
    if (isTimed(t)) { if (!sawTimed && t.kind === "note" && t.lyric) inherit = { lyric: t.lyric, ...(t.hyph ? { hyph: true } : {}) }; sawTimed = true; seg += t.dur; continue; }
    (seg > 0 ? mid : lead).push(t);
  }
  if (!flush() || first < 0) return st;
  const nt = [...tk.slice(0, sel.from), ...out, ...tk.slice(sel.to)];
  dropTieAfter(nt, sel.from + out.length - 1);
  return next({ ...st, log: [] }, nt, { sel: { from: first, to: first + 1 }, caret: first + 1, nextId: id });
}
/** 改这个音（只选了一个）：XOR 音高。休止 = 变成这个音（一样长）；空音高的音（詞先）= 填上；有这个音高 = 拿掉，最后一个拿掉 = 一样长的休止；
 *  没有 = 叠上去（mono = 单声乐器的声部：换掉，不叠）。选区留在它身上。 */
function xorSingle(st: EditorState, i: number, pitch: Pitch, input: InputState, mono: boolean): EditorState {
  const tk = tr(st), t = tk[i], nt = tk.slice();
  if (t.kind === "rest") nt[i] = { kind: "note", id: t.id, pitch, dur: t.dur, lyric: null } as Token;
  else if (t.kind === "note" && !t.pitch) nt[i] = { ...t, pitch };
  else if (t.kind === "note") {
    const ps = allPitches(t), m = midiOf(pitch), has = ps.some((q) => midiOf(q) === m);
    if (mono) { if (has && ps.length === 1) return { ...st, input }; nt[i] = withPitches(t, [pitch]); }
    else if (has && ps.length === 1) { nt[i] = { kind: "rest", id: t.id, dur: t.dur } as Token; dropTieAfter(nt, i); }
    else nt[i] = withPitches(t, has ? ps.filter((q) => midiOf(q) !== m) : [...ps, pitch]);
  } else return st;
  return next({ ...st, input }, nt, { sel: { from: i, to: i + 1 }, caret: i + 1 });
}
/** 改这个音的长短（只选了一个）：by > 0 = 长一步（先吃后面紧挨着的休止，不够才推）；by < 0 = 短一步（空出来的那截变成休止，后面不挪；短到不合法 = 不动）。 */
function resizeSingle(st: EditorState, i: number, by: number): EditorState {
  const tk = tr(st), t = tk[i] as Timed, d = t.dur + by;
  if (!validDur(d)) return st;
  if (by < 0) { const nt = tk.slice(); nt[i] = { ...t, dur: d } as Token; nt.splice(i + 1, 0, { kind: "rest", id: st.nextId, dur: -by } as Token); return next(st, nt, { nextId: st.nextId + 1, sel: { from: i, to: i + 1 }, caret: i + 1 }); }
  const e = eatRests(tk, i + 1, by), nt = [...tk.slice(0, i), { ...t, dur: d } as Token, ...e.keep, ...tk.slice(e.end)];
  return next(st, nt, { sel: { from: i, to: i + 1 }, caret: i + 1 });
}

/** 结构记号（小节线 / 反复 / 跳转）插在光标处时，光标前面紧挨着的曲级记号让到它后面（v0.10.39：纸头强制写了力度之后，在纸头插 |: 会落在力度后面 = 第二遍不重读这个力度）。 */
const behindPhrase = (toks: Token[], at: number, h: number): number => { let i = at; while (i > h && isPhraseMark(toks[i - 1])) i--; return i; };
/** 反复小节线（pad 符号层「反复」菜单）：光标紧挨着一条小节线（前面或后面）= 把它改成反复的（|: 和 :| 撞在同一条上 = :|:）；否则在光标处插一条。
 *  repeat = null = 改回普通小节线。times 只给 :|（一共放几遍，2 = 不写）。 */
export function setRepeatBar(st: EditorState, repeat: Repeat | null, times?: number): EditorState {
  const toks = tr(st), h = headLen(toks), was = st.sel ? st.sel.to : st.caret, at = behindPhrase(toks, was, h);
  const near = toks[at - 1]?.kind === "bar" && at - 1 >= h ? at - 1 : toks[at]?.kind === "bar" ? at : -1;
  const mk = (b: BarTok): BarTok => {
    let r: Repeat | null = repeat;
    if (repeat && b.repeat && b.repeat !== repeat) r = "both";   // |: + :| 同一条 = :|:
    const { repeat: _r, times: _t, style: _st, ...rest } = b;   // 改成反复的 = 段落线 / 终止线的样子去掉
    const tm = r === "end" || r === "both" ? (times ?? b.times) : undefined;
    return { ...rest, ...(r ? { repeat: r } : {}), ...(tm && tm > 2 ? { times: tm } : {}) };
  };
  const nt = toks.slice();
  if (near >= 0) { nt[near] = mk(toks[near] as BarTok); return next(st, nt, { sel: null }); }
  if (!repeat) return st;
  const id = st.nextId;
  nt.splice(at, 0, mk({ kind: "bar", id }));
  return next(st, nt, { caret: was + 1, sel: null, nextId: id + 1, log: [] });
}
/** 段落线 ‖ / 终止线（v0.9.32）：光标挨着一条小节线（前面或后面）= 把它改成这种（反复去掉）；否则在光标处插一条。null = 改回普通小节线。 */
export function setBarStyle(st: EditorState, style: "double" | "final" | null): EditorState {
  const toks = tr(st), h = headLen(toks), was = st.sel ? st.sel.to : st.caret, at = behindPhrase(toks, was, h);
  const near = toks[at - 1]?.kind === "bar" && at - 1 >= h ? at - 1 : toks[at]?.kind === "bar" ? at : -1;
  const nt = toks.slice();
  if (near >= 0) { const { repeat: _r, times: _t, style: _s, ...rest } = toks[near] as BarTok; nt[near] = { ...rest, ...(style ? { style } : {}) }; return next(st, nt, { sel: null }); }
  if (!style) return st;
  const id = st.nextId; nt.splice(at, 0, { kind: "bar", id, style });
  return next(st, nt, { caret: was + 1, sel: null, nextId: id + 1, log: [] });
}
/** 房子 / 跳转记号：插在光标处（同调号 / 拍号 / 速度，是结构不是表情）。光标后面紧挨着小节线 = 插在小节线后面（房子从下一小节开头起）。 */
export function insertNav(st: EditorState, what: NavWhat, nums?: number[]): EditorState {
  const toks = tr(st), was = st.sel ? st.sel.from : st.caret; let at = behindPhrase(toks, was, headLen(toks));
  if (what === "ending" && toks[at]?.kind === "bar") at++;
  const id = st.nextId, nt = toks.slice();
  nt.splice(at, 0, { kind: "nav", id, what, ...(what === "ending" ? { nums: nums && nums.length ? [...nums].sort((a, b) => a - b) : [1] } : {}) });
  return next(st, nt, { caret: Math.max(at, was) + 1, sel: null, nextId: id + 1, log: [] });
}
/** 选区里清掉记号（2026-10-10 user「批量修改，删除曲级（你之前分了曲级vs音符级）力度记号的方法，而不是得一个个手删 场景是我把人声的notes给复制到其他的轨里面之后，
 *  想把之前调校的力度和articulation给删了按新乐器的特性写」）。phrase = 曲级：力度字 / 渐强渐弱 / 渐到 / 风格（选区起点前紧挨着第一个音的也算，同复制）；
 *  note = 音级：演奏法 / 音头 / 音内起伏 / 连线 / 呼吸 / 出声的换气 / 气声；all = 两样。音、歌词、叠音、结构记号（调号拍号速度、反复、句号）不动。没东西可清 = 原样。 */
export function clearMarks(st: EditorState, which: "phrase" | "note" | "all"): EditorState {
  if (!st.sel) return st;
  const toks = tr(st), h = headLen(toks), { from, to } = st.sel;
  const isPhrase = isPhraseMark;
  let a = from; while (a > h && isPhrase(toks[a - 1])) a--;
  const out: Token[] = []; let before = 0, inside = 0, touched = false;
  toks.forEach((t, i) => {
    if (which !== "note" && i >= a && i < to && isPhrase(t)) { if (i < from) before++; else inside++; return; }
    if (which !== "phrase" && i >= from && i < to && t.kind === "note" && (t.art || t.slur || t.inhale)) {
      const { art: _a, slur: _s, inhale: _i, ...rest } = t; out.push(rest as Token); touched = true; return;   // 音内起伏在演奏法里（v0.9.44），一起清
    }
    out.push(t);
  });
  if (!before && !inside && !touched) return st;
  const f = from - before, e = to - before - inside;
  return next(st, out, e > f ? { sel: { from: f, to: e }, caret: e, log: [] } : { sel: null, caret: f, log: [] });
}
export function writeBar(st: EditorState): EditorState {
  const at = st.sel ? st.sel.to : st.caret, id = st.nextId, tokens = tr(st).slice();
  // 小节线也是 XOR（2026-10-10 user「wishlist 小节线应该也是xor，有时候误加的小节线一直删不掉」）：光标紧挨在一根人插的普通小节线后面 = 再按一下去掉它（反复小节线走「反复」菜单，不动）
  const prev = tokens[at - 1];
  if (!st.sel && at - 1 >= headLen(tokens) && prev?.kind === "bar" && !prev.repeat && !prev.style) { tokens.splice(at - 1, 1); return next(st, tokens, { caret: at - 1, sel: null, log: [] }); }
  tokens.splice(at, 0, { kind: "bar", id });
  return next(st, tokens, { caret: at + 1, sel: null, nextId: id + 1, log: [] });
}
// ── 修：演奏法 / 力度 / 呼吸（2026-10-08 by Claude Opus 5.5）────────────────────────────
/** 一个音的演奏法（按 ARTS 的顺序）。 */
export const artOf = (t: NoteTok): Art[] => t.art ?? [];
/** 开 / 关一种演奏法（空了 = 去掉 art 字段，存档不多出空数组）。 */
export function withArt(t: NoteTok, a: Art, on: boolean): NoteTok {
  if (on && a === "arpeggio" && !t.chord?.length) return t;   // 琶音只挂在和弦上（v0.9.46）
  const set = new Set(artOf(t)); if (on) { for (const g of [ATTACKS, SWELL_ARTS]) if (g.includes(a)) for (const x of g) set.delete(x); set.add(a); } else set.delete(a);   // 音头那一组互斥；音内起伏那一组互斥
  const art = ARTS.filter((x) => set.has(x));
  const base = !set.has("breath") && t.inhale ? (({ inhale: _i, ...r }) => r)(t) : t;   // 呼吸去掉 = 出声的换气一起去掉
  if (art.length) return { ...base, art };
  const { art: _a, ...rest } = base; return rest;
}
/** 选区里的音的下标。 */
const selNoteIdx = (st: EditorState): number[] => { if (!st.sel) return []; const out: number[] = []; for (let i = st.sel.from; i < st.sel.to; i++) if (tr(st)[i]?.kind === "note") out.push(i); return out; };
/** 选区里每种演奏法：都有 / 有的有 / 都没有（选区条的开关亮不亮）。 */
export function artStateSel(st: EditorState): Record<Art, "all" | "some" | "none"> {
  const idx = selNoteIdx(st), toks = tr(st), out = {} as Record<Art, "all" | "some" | "none">;
  for (const a of ARTS) { const n = idx.filter((i) => artOf(toks[i] as NoteTok).includes(a)).length; out[a] = !idx.length || n === 0 ? "none" : n === idx.length ? "all" : "some"; }
  return out;
}
/** 选区里的音切一种演奏法：都有 = 都去掉，否则都加上（选区留着，接着改别的）。 */
export function toggleArtSel(st: EditorState, a: Art): EditorState {
  const idx = selNoteIdx(st); if (!idx.length) return st;
  const on = artStateSel(st)[a] !== "all", nt = tr(st).slice();
  let changed = false; for (const i of idx) { const u = withArt(nt[i] as NoteTok, a, on); if (u !== nt[i]) { nt[i] = u; changed = true; } }
  return changed ? next(st, nt) : st;   // 一个都没变（比如单音挂琶音）= 原样，不记一步
}
/** 演奏法（pad 符号层：跳音 / 重音 / 保持 / 呼吸）：有选区 = 选中的音整组切（同选区条「修」）；没选区 = 光标前最近的那个音切
 *  （中间只隔着句号 / 力度 / 小节线这类不占时值的也算）；前面是休止或没有音 = 原样（返回 null 让界面说一声）。 */
export function toggleArtBefore(st: EditorState, a: Art): EditorState | null {
  if (st.sel) { const nx = toggleArtSel(st, a); return nx === st ? null : nx; }
  const toks = tr(st);
  for (let i = st.caret - 1; i >= headLen(toks); i--) {
    const t = toks[i];
    if (t.kind === "rest") return null;
    if (t.kind !== "note") continue;
    const u = withArt(t, a, !artOf(t).includes(a)); if (u === t) return null;   // 没变（单音挂琶音）= null，让界面说一声
    const nt = toks.slice(); nt[i] = u;
    return next(st, nt);
  }
  return null;
}
export const toggleBreath = (st: EditorState): EditorState | null => toggleArtBefore(st, "breath");
/** 出声的换气（轻吸 / 深吸）：给光标前那个音（有选区 = 选中的音）加一个听得见的呼吸——没有呼吸记号就连逗号一起加上；
 *  已经是这一档 = 整个呼吸去掉（同「再点 = 去掉」）；是另一档 = 换档。前面是休止 / 没有音 = null。 */
export function toggleInhaleBefore(st: EditorState, level: "soft" | "big"): EditorState | null {
  const set = (t: NoteTok, on: boolean): NoteTok => (on ? { ...withArt(t, "breath", true), inhale: level } : withArt(t, "breath", false));
  if (st.sel) {
    const idx = selNoteIdx(st); if (!idx.length) return null;
    const on = !idx.every((i) => (tr(st)[i] as NoteTok).inhale === level), nt = tr(st).slice();
    for (const i of idx) nt[i] = set(nt[i] as NoteTok, on);
    return next(st, nt);
  }
  const toks = tr(st);
  for (let i = st.caret - 1; i >= headLen(toks); i--) {
    const t = toks[i];
    if (t.kind === "rest") return null;
    if (t.kind !== "note") continue;
    const nt = toks.slice(); nt[i] = set(t, t.inhale !== level);
    return next(st, nt);
  }
  return null;
}
/** 连线（选区）：选中的音连起来——前 n−1 个标「连到下一个」；只选了一个 = 它连到下一个音。都连着 = 都去掉。没选音 = 原样。 */
export function toggleSlurSel(st: EditorState): EditorState {
  const idx = selNoteIdx(st); if (!idx.length) return st;
  const on = idx.length === 1 ? idx : idx.slice(0, -1), toks = tr(st), nt = toks.slice();
  const all = on.every((i) => (toks[i] as NoteTok).slur);
  for (const i of on) nt[i] = withSlur(nt[i] as NoteTok, !all);
  return next(st, nt);
}
/** 连线（pad 符号层）：有选区 = 选区那样；没有 = 光标前最近的那个音连到下一个音（再点 = 去掉）；前面是休止 / 没有音 = null。 */
export function toggleSlurBefore(st: EditorState): EditorState | null {
  if (st.sel) { const nx = toggleSlurSel(st); return nx === st ? null : nx; }
  const toks = tr(st);
  for (let i = st.caret - 1; i >= headLen(toks); i--) {
    const t = toks[i];
    if (t.kind === "rest") return null;
    if (t.kind !== "note") continue;
    const nt = toks.slice(); nt[i] = withSlur(t, !t.slur); return next(st, nt);
  }
  return null;
}
/** 选区里的连线状态（「修」那一排的开关）：都连着 / 有些 / 没有。目标 = 同 toggleSlurSel（前 n−1 个；只选一个 = 它自己）。 */
export function slurStateSel(st: EditorState): "all" | "some" | "none" {
  const idx = selNoteIdx(st); if (!idx.length) return "none";
  const on = idx.length === 1 ? idx : idx.slice(0, -1), n = on.filter((i) => (tr(st)[i] as NoteTok).slur).length;
  return n === 0 ? "none" : n === on.length ? "all" : "some";
}
/** 音内的力度起伏（pad 符号层）：有选区 = 选中的音都切成这个（都是 = 去掉）；没有 = 光标前最近的那个音切（再点 = 去掉，换一种 = 换）；前面是休止 / 没音 = null。 */
export function toggleSwell(st: EditorState, w: Swell): EditorState | null {
  const set = (t: NoteTok, on: boolean): NoteTok => (on ? withArt(t, SWELL_ART[w], true) : SWELL_ARTS.reduce((u, a) => withArt(u, a, false), t));   // 演奏法里的一组（v0.9.44）
  if (st.sel) {
    const idx = selNoteIdx(st); if (!idx.length) return null;
    const toks = tr(st), all = idx.every((i) => swellOf(toks[i]) === w), nt = toks.slice();
    for (const i of idx) nt[i] = set(nt[i] as NoteTok, !all);
    return next(st, nt);
  }
  const toks = tr(st);
  for (let i = st.caret - 1; i >= headLen(toks); i--) {
    const t = toks[i];
    if (t.kind === "rest") return null;
    if (t.kind !== "note") continue;
    const nt = toks.slice(); nt[i] = set(t, swellOf(t) !== w); return next(st, nt);
  }
  return null;
}
export function withSlur(t: NoteTok, on: boolean): NoteTok { if (on) return { ...t, slur: true }; const { slur: _s, ...rest } = t; return rest; }
/** 第 i 个 token 那儿生效的力度（往前找最近的力度记号；没有 = mf）。 */
/** 第 i 个 token 那儿生效的力度记号（往前找最近的）；前面一个力度记号都没有 = null（= 用演奏者的默认力度，不当 mf 算）。 */
export function dynMarkAt(tokens: Token[], i: number): Dyn | null {
  for (let j = Math.min(i, tokens.length) - 1; j >= 0; j--) { const t = tokens[j]; if (t.kind === "dyn") return t.value; }
  return null;
}
export function dynAt(tokens: Token[], i: number): Dyn {
  for (let j = Math.min(i, tokens.length) - 1; j >= 0; j--) { const t = tokens[j]; if (t.kind === "dyn") return t.value; }
  return DEFAULT_DYN;
}
/** 符号层的力度记号 / 渐强渐弱挂在哪个音（或休止）上（2026-10-08 深夜 Opus 5.5；AI 提「力度改成落在光标前那个音（和音头记号一样）」，user「做」）：
 *  有选区 = 选区里第一个音；没选区 = **光标前那个音**（写完一个音按 f = 这个音起是 f，同跳音 / 重音）；光标在最前面（前面没有音）= 后面第一个音。没有音 = -1。 */
export function markAnchor(st: EditorState): number {
  const toks = tr(st), h = headLen(toks);
  if (st.sel) { for (let i = Math.max(h, st.sel.from); i < Math.min(toks.length, st.sel.to); i++) if (isTimed(toks[i])) return i; return -1; }
  for (let i = Math.min(st.caret, toks.length) - 1; i >= h; i--) if (isTimed(toks[i])) return i;
  for (let i = Math.max(h, st.caret); i < toks.length; i++) if (isTimed(toks[i])) return i;
  return -1;
}
/** 那个音前面紧挨着的一串不占时值的 token（力度 / 渐强渐弱 / 句号 / 中途记号）= [a, anchor)；不过小节线。 */
function runBefore(toks: Token[], anchor: number): number {
  let a = anchor; while (a > headLen(toks) && !isTimed(toks[a - 1]) && toks[a - 1].kind !== "bar") a--;
  return a;
}
/** 删 / 插一个 token 之后光标和选区跟着挪（pos = 插 / 删的位置，d = ±1）。 */
const shiftAt = (st: EditorState, d: number, pos: number) => ({ sel: st.sel ? { from: st.sel.from + (st.sel.from >= pos ? d : 0), to: st.sel.to + (st.sel.to > pos || (st.sel.to === pos && d > 0) ? d : 0) } : null, caret: st.caret + (st.caret >= pos ? d : 0) });
/** 力度记号放在 markAnchor 那个音上：那儿已经有力度记号 = 改它；value null = 去掉。排在那儿的渐强渐弱前面（「mp <」的顺序）。 */
export function setDynSel(st: EditorState, value: Dyn | null, ramp?: boolean): EditorState {
  const toks = tr(st), an = markAnchor(st);
  if (an < 0) return st;
  const a = runBefore(toks, an), nt = toks.slice();
  let k = -1; for (let i = a; i < an; i++) if (toks[i].kind === "dyn") k = i;
  if (k >= 0) {
    if (value === null) { nt.splice(k, 1); return next(st, nt, shiftAt(st, -1, k)); }
    const d = { ...(nt[k] as DynTok), value }; if (ramp === true) d.ramp = true; else if (ramp === false) delete d.ramp;
    nt[k] = d; return next(st, nt);
  }
  if (value === null) return st;
  let at = an; for (let i = a; i < an; i++) if (toks[i].kind === "hairpin") { at = i; break; }
  const id = st.nextId; nt.splice(at, 0, { kind: "dyn", id, value, ...(ramp ? { ramp: true as const } : {}) });
  return next({ ...st, nextId: id + 1 }, nt, shiftAt(st, 1, at));
}
/** 踏板（11-1）：第 at 个 token 之前这一种踏板踩着没有——从这条轨这张纸的开头照记号数（不起作用的不改状态；换踏板 = 踩着）。
 *  默认 = 抬着（乐手的默认 = 11-3，到时候从这里接）。和出声同一个读法（score/pedal.ts sustainSpans）。 */
export function pedalDownAt(toks: readonly Token[], at: number, which: PedalKind, startDown = false): boolean {   // startDown = 这一段开头就踩着（乐手默认留住音，踏板 11-3；只有延音那一种由宿主给）
  let down = startDown;
  for (let i = headLen(toks as Token[]); i < Math.min(at, toks.length); i++) { const t = toks[i]!; if (t.kind === "pedal" && t.which === which) down = t.act !== "up"; }
  return down;
}
/** 光标处（markAnchor 那个音）这一种踏板：那个音前面踩着没有（down，不算挂在它身上的那个）+ 它身上已经挂着的这一种的记号（mark）。符号层「踏板」小菜单的字跟着它。 */
export function pedalHere(st: EditorState, which: PedalKind, startDown = false): { down: boolean; mark: PedalTok | null } | null {
  const toks = tr(st), an = markAnchor(st); if (an < 0) return null;
  const a = runBefore(toks, an); let mark: PedalTok | null = null;
  for (let i = a; i < an; i++) { const t = toks[i]!; if (t.kind === "pedal" && t.which === which) mark = t; }
  return { down: pedalDownAt(toks, a, which, startDown), mark };
}
/** 符号层「踏板」（11-1，设计稿第 6 节）：踏板记号挂在 markAnchor 那个音上（同力度：写完一个音按 = 从这个音起）。
 *  那个音上已经有同一种踏板的记号：同一个动作 = 去掉（再按一下撤回），别的动作 = 改成这个。有选区 = 「把这一段踩住」：选区第一个音前面踩下、选区后面抬起（act 不看）。
 *  回 idle = 写上的那个不起作用（这里本来就踩着又踩 = "already"；本来没踩又抬 = "notDown"）：照写、画灰，调用方说一句为什么。 */
export function insertPedal(st: EditorState, which: PedalKind, act: PedalTok["act"], startDown = false): { st: EditorState; did: "added" | "changed" | "removed" | "span" | "none"; idle?: "already" | "notDown" } {
  const toks = tr(st), an = markAnchor(st);
  if (an < 0) return { st, did: "none" };
  if (st.sel) {
    const end = Math.min(st.sel.to, toks.length), nt = toks.slice(), id = st.nextId;
    nt.splice(end, 0, { kind: "pedal", id: id + 1, which, act: "up" });
    nt.splice(an, 0, { kind: "pedal", id, which, act: "down" });
    const idle = pedalDownAt(toks, an, which, startDown) ? "already" as const : undefined;
    return { st: next({ ...st, nextId: id + 2 }, nt, { sel: { from: st.sel.from + (an >= st.sel.from ? 0 : 1), to: end + 2 }, caret: end + 2, log: [] }), did: "span", ...(idle ? { idle } : {}) };
  }
  const a = runBefore(toks, an), nt = toks.slice();
  let k = -1; for (let i = a; i < an; i++) { const t = toks[i]!; if (t.kind === "pedal" && t.which === which) k = i; }
  if (k >= 0) {
    const old = toks[k] as PedalTok;
    if (old.act === act) { nt.splice(k, 1); return { st: next(st, nt, shiftAt(st, -1, k)), did: "removed" }; }
    nt[k] = { ...old, act };
    const idle = act === "down" && pedalDownAt(toks, k, which, startDown) ? "already" as const : act === "up" && !pedalDownAt(toks, k, which, startDown) ? "notDown" as const : undefined;
    return { st: next(st, nt), did: "changed", ...(idle ? { idle } : {}) };
  }
  const id = st.nextId; nt.splice(an, 0, { kind: "pedal", id, which, act });
  const idle = act === "down" && pedalDownAt(toks, an, which, startDown) ? "already" as const : act === "up" && !pedalDownAt(toks, an, which, startDown) ? "notDown" as const : undefined;
  return { st: next({ ...st, nextId: id + 1 }, nt, shiftAt(st, 1, an)), did: "added", ...(idle ? { idle } : {}) };
}
/** 渐强 / 渐弱记号放在 markAnchor 那个音上（从这个音起）：那儿已经有同方向的 = 去掉，反方向的 = 换。 */
export function toggleHairpin(st: EditorState, dir: "cresc" | "dim"): EditorState {
  const toks = tr(st), an = markAnchor(st);
  if (an < 0) return st;
  const a = runBefore(toks, an), nt = toks.slice();
  let k = -1; for (let i = a; i < an; i++) if (toks[i].kind === "hairpin") { k = i; break; }
  if (k >= 0) {
    const h = toks[k] as HairpinTok;
    if (h.dir === dir) { nt.splice(k, 1); return next(st, nt, shiftAt(st, -1, k)); }
    nt[k] = { ...h, dir }; return next(st, nt);
  }
  const id = st.nextId; nt.splice(an, 0, { kind: "hairpin", id, dir });
  return next({ ...st, nextId: id + 1 }, nt, shiftAt(st, 1, an));
}
/** 风格记号（拍子轻重；2026-10-08 深夜 Opus 5.5）：放在光标前那个音上（同力度记号 / 渐强渐弱，markAnchor）——从这个音起到这张纸结尾（或下一个风格记号）。
 *  那儿已经有一个：同一个风格 = 去掉，别的 = 换（幅度留着）。 */
export function setGroove(st: EditorState, style: string): EditorState {
  const toks = tr(st), an = markAnchor(st);
  if (an < 0) return st;
  const a = runBefore(toks, an), nt = toks.slice();
  let k = -1; for (let i = a; i < an; i++) if (toks[i].kind === "groove") { k = i; break; }
  if (k >= 0) {
    const g = toks[k] as GrooveTok;
    if (g.style === style) { nt.splice(k, 1); return next(st, nt, shiftAt(st, -1, k)); }
    nt[k] = { ...g, style }; return next(st, nt);
  }
  const id = st.nextId; nt.splice(a, 0, { kind: "groove", id, style });   // 排在这串记号最前面（力度字 / 发夹在它后面，挨着音）
  return next({ ...st, nextId: id + 1 }, nt, shiftAt(st, 1, a));
}
/** 渐到（2026-10-08 深夜 Opus 5.5）：下标 i 那个力度记号后面，这张纸里（到 end 为止）下一个力度记号写着渐到、中间没有手写的渐强渐弱 = 它的下标；否则 -1。 */
export function rampTarget(tokens: Token[], i: number, end = tokens.length): number {
  for (let j = i + 1; j < end; j++) { const t = tokens[j]; if (t.kind === "hairpin") return -1; if (t.kind === "dyn") return t.ramp ? j : -1; }
  return -1;
}
/** 渐到的起点：下标 j 那个（写着渐到的）力度记号前面，这张纸里（从 start 起）上一个力度记号的下标。
 *  没有 = "none"（前面没有力度记号，渐到不起作用）；中间隔着手写的渐强渐弱 = "hairpin"（手写的说了算，渐到不起作用）。 */
export function rampSource(tokens: Token[], j: number, start = 0): number | "none" | "hairpin" {
  for (let k = j - 1; k >= start; k--) { const t = tokens[k]; if (t.kind === "hairpin") return "hairpin"; if (t.kind === "dyn") return k; }
  return "none";
}
/** markAnchor 那个音上写着的力度记号（没有 = null；选区条 / 符号层上亮哪一个）。 */
export function dynMarkSel(st: EditorState): Dyn | null {
  const toks = tr(st), an = markAnchor(st); if (an < 0) return null;
  let v: Dyn | null = null; for (let i = runBefore(toks, an); i < an; i++) { const t = toks[i]; if (t.kind === "dyn") v = t.value; }
  return v;
}

/** 纸隐藏 / 显示（隐藏 = 不放；谱上还在、折叠着）。 */
export function setPaperHidden(st: EditorState, paperId: string, hidden: boolean): EditorState {
  const papers = st.song.papers.map((p) => (p.id !== paperId ? p : hidden ? { ...p, hidden: true } : (({ hidden: _h, ...rest }) => rest)(p)));
  return { ...st, song: { ...st.song, papers } };
}

/** 在光标处（有选中 = 选中开头）插一个记号。插的地方前后连着的记号里已有同类 → 改它，不再插一个（谱头就是这样被改的）。
 *  返回记号的下标，fresh = 新插的（界面打开它的编辑框；没改值就关 = 撤掉）。 */
export function writeMark(st: EditorState, v: MarkVal): { st: EditorState; index: number; fresh: boolean } {
  const at = st.sel ? st.sel.from : st.caret, tokens = tr(st);
  let a = at, b = at;
  while (a > 0 && isMark(tokens[a - 1])) a--;
  while (b < tokens.length && isMark(tokens[b])) b++;
  for (let i = a; i < b; i++) if (tokens[i].kind === v.kind) return { st: setMark({ ...leave(st), sel: null }, i, v), index: i, fresh: false };
  const id = st.nextId, nt = tokens.slice();
  const ins = (v.kind === "key" && "mode" in v && v.mode !== "minor" ? (({ mode: _m, ...r }) => r)(v) : v);   // 「1=」明写大调：不留 mode: undefined
  nt.splice(at, 0, { ...ins, id } as MarkTok);
  if (v.kind === "key") respellFrom(nt, at);   // 插调号：它管的音跟着按调号拼写
  return { st: next(st, nt, { caret: at + 1, sel: null, nextId: id + 1, log: [] }), index: at, fresh: true };
}
/** 调号 i 管的那一段音（到下一个调号为止）按它简化拼写（音高不动；调外音、𝄪 / 𝄫 照写）。原地改 nt。
 *  user 2026-10-08「刚才那个是我移调之后没有自动匹配…因为我移了好几个调找听的对的」：半音移调不动调号（音按旧调拼成一片 ♭），
 *  再把调号改成听着对的那个调——音还是旧拼法、满篇临时记号。现在改 / 插调号时它管的音顺手换成调号里的写法。 */
function respellFrom(nt: Token[], i: number): void {
  const k = nt[i]; if (k?.kind !== "key") return;
  for (let j = i + 1; j < nt.length && nt[j].kind !== "key"; j++) {
    const t = nt[j]; if (t.kind !== "note" || !t.pitch) continue;
    const ps = allPitches(t), qs = ps.map((q) => keySpell(q, k.fifths));
    if (qs.some((q, n) => q !== ps[n])) nt[j] = withPitches(t, qs);
  }
}
/** 换调号（插一个调号记号）。 */
export const writeKey = (st: EditorState, fifths: number): EditorState => writeMark(st, { kind: "key", fifths, ...(keyMinorAt(tr(st), st.sel ? st.sel.from : st.caret) ? { mode: "minor" as const } : {}) }).st;   // 新插的调号：大调 / 小调跟着这里原来的
/** 改一个记号的值（种类不变）。输入的「1=」不跟着变（输入设备自己的调）。 */
export function setMark(st: EditorState, i: number, v: MarkVal): EditorState {
  const t = tr(st)[i];
  if (!t || t.kind !== v.kind) return st;
  const nt = tr(st).slice();
  if (v.kind === "key" && t.kind === "key") {   // 只给了几个升降号（记号框的小格）= 大调 / 小调照原来的；明写了 mode（含 undefined = 大调）才换
    const { mode: _m, ...rest } = v, minor = "mode" in v ? v.mode === "minor" : t.mode === "minor";
    nt[i] = { ...rest, id: t.id, ...(minor ? { mode: "minor" as const } : {}) };
  } else nt[i] = { ...v, id: t.id } as MarkTok;
  if (v.kind === "key") respellFrom(nt, i);   // 改调号：它管的音跟着按调号拼写（同一步，能撤销）
  const n2 = next(st, nt, {});
  if (v.kind === "tempo" && i < headLen(nt)) {   // 改这张纸开头的速度 = 这张纸每一行的谱头都写齐（速度是这张纸的）
    const paper = n2.song.papers.find((p) => p.id === st.at.paper);
    if (paper) return { ...n2, song: { ...n2.song, papers: n2.song.papers.map((p) => (p.id === paper.id ? withSheetBpm(p, v.bpm) : p)) } };
  }
  return n2;
}
// ── 谱头这一处（v0.16.8，user 11-07「调号就开头的调号、拍号和谱号，他们是同一个碰撞箱子你点进去之后，三个都可以设」「速度也要放进谱头面板」）：
//   谱号 / 调号 / 拍号 / 速度挨在一起的那一小串 = 一处；纸开头那一处 = 这张纸从头的设置（调号 / 拍号 / 速度去不掉），中途的 = 从这里起的变化（能去掉）。
const HEADER_KINDS: ReadonlySet<string> = new Set(["key", "time", "tempo", "clef"]);
/** 一处在 track 里的范围 [a, b)；head = 这张纸开头那一处。 */
export interface HeaderSpot { a: number; b: number; head: boolean }
/** i 所在 / 紧挨着的那一处：往两边扩到不是谱号 / 调号 / 拍号 / 速度为止；两个音之间的空地 = 空的一处（a = b）。挨着纸开头 = 开头那一处。 */
export function headerSpot(tokens: Token[], i: number): HeaderSpot {
  let a = Math.max(0, Math.min(i, tokens.length)), b = a;
  while (a > 0 && HEADER_KINDS.has(tokens[a - 1].kind)) a--;
  while (b < tokens.length && HEADER_KINDS.has(tokens[b].kind)) b++;
  return { a, b, head: a === 0 };
}
/** 这一处写着的（没写 = null）。 */
/** minor = 这一处的调号写着「小调」（没有调号 = null）。 */
export interface HeaderVals { clef: ClefName | null; key: number | null; minor: boolean | null; time: { beats: number; beatType: number } | null; tempo: number | null }
export function headerVals(tokens: Token[], spot: HeaderSpot): HeaderVals {
  const v: HeaderVals = { clef: null, key: null, minor: null, time: null, tempo: null };
  for (let i = spot.a; i < spot.b; i++) {
    const t = tokens[i];
    if (t.kind === "clef" && v.clef === null) v.clef = t.clef;
    else if (t.kind === "key" && v.key === null) { v.key = t.fifths; v.minor = t.mode === "minor"; }
    else if (t.kind === "time" && v.time === null) v.time = { beats: t.beats, beatType: t.beatType };
    else if (t.kind === "tempo" && v.tempo === null) v.tempo = t.bpm;
  }
  return v;
}
/** 改这一处：没写的项不动，null = 去掉（开头的调号 / 拍号 / 速度去不掉）。这一处理成 调号 → 拍号 → 速度 → 谱号 的顺序（纸开头只能由调号 / 拍号 / 速度打头），
 *  原来的记号留着 id。改调号 = 它管的音按新调号拼写；改开头的速度 = 这张纸每一行写齐（同 setMark）。光标在这条 track 上 = 跟着挪。 */
export type HeaderPatch = Partial<HeaderVals>;
export function setHeaderAt(st: EditorState, paperId: string, partId: string, spot: HeaderSpot, patch: HeaderPatch): EditorState {
  const paper = st.song.papers.find((p) => p.id === paperId), toks = paper?.tracks[partId]; if (!paper || !toks) return st;
  const old = toks.slice(spot.a, spot.b), cur = headerVals(toks, spot), pick = <K extends Token["kind"]>(k: K) => old.find((t) => t.kind === k) as Extract<Token, { kind: K }> | undefined;
  const want: HeaderVals = { ...cur };
  for (const k of ["clef", "key", "time", "tempo"] as const) if (patch[k] !== undefined && !(spot.head && k !== "clef" && patch[k] === null)) (want as unknown as Record<string, unknown>)[k] = patch[k];
  // 大调 / 小调跟着调号走（v0.16.83）：没调号 = 没有；换调号不说 = 照原来的（这一处原来没调号 = 照这里生效的）
  if (want.key === null) want.minor = null;
  else if (patch.minor !== undefined && patch.minor !== null) want.minor = patch.minor;
  else if (want.minor === null) want.minor = keyMinorAt(toks, spot.a);
  if (JSON.stringify(want) === JSON.stringify(cur)) return st;   // 值没变 = 不改（不多记一步撤销；输入框回车又失焦会触发两次）
  let id = st.nextId;
  const build: Token[] = [];
  if (want.key !== null) build.push({ id: pick("key")?.id ?? id++, kind: "key", fifths: want.key, ...(want.minor ? { mode: "minor" as const } : {}) });
  if (want.time !== null) build.push({ ...(pick("time") ?? { id: id++ }), kind: "time", beats: want.time.beats, beatType: want.time.beatType } as TimeTok);
  if (want.tempo !== null) build.push({ ...(pick("tempo") ?? { id: id++ }), kind: "tempo", bpm: want.tempo } as TempoTok);
  if (want.clef !== null) build.push({ ...(pick("clef") ?? { id: id++ }), kind: "clef", clef: want.clef } as ClefTok);
  const nt = [...toks.slice(0, spot.a), ...build, ...toks.slice(spot.b)];
  if (want.key !== null && want.key !== cur.key) respellFrom(nt, spot.a);   // 调号排在这一处最前面
  let song = withTrack(st.song, paperId, partId, nt);
  if (spot.head && want.tempo !== null && want.tempo !== cur.tempo) song = { ...song, papers: song.papers.map((p) => (p.id === paperId ? withSheetBpm(p, want.tempo!) : p)) };
  const here = st.at.paper === paperId && st.at.part === partId, d = build.length - old.length;
  const caret = !here ? st.caret : st.caret >= spot.b ? st.caret + d : st.caret > spot.a ? spot.a + build.length : st.caret;
  return { ...st, song, caret: Math.max(headLen(nt), Math.min(nt.length, caret)), nextId: id };
}
/** 纸开头切大调 / 小调（v0.16.83）：这张纸上开头调号和这一行一样的声部一起切（大调小调是这段音乐的事，不是某件乐器的事），
 *  调号不一样的不动。一步撤销（返回一个新状态）；n = 改了几行（含这一行），面板照实说。 */
export function setPaperHeadMinor(st: EditorState, paperId: string, partId: string, minor: boolean): { st: EditorState; n: number } {
  const paper = st.song.papers.find((p) => p.id === paperId), mine = paper?.tracks[partId]; if (!paper || !mine) return { st, n: 0 };
  const f = headerVals(mine, headerSpot(mine, 0)).key; if (f === null) return { st, n: 0 };
  let cur = st, n = 0;
  for (const p of st.song.parts) {
    const toks = cur.song.papers.find((x) => x.id === paperId)?.tracks[p.id]; if (!toks) continue;
    const spot = headerSpot(toks, 0), v = headerVals(toks, spot); if (v.key !== f || v.minor === minor) continue;
    const nx = setHeaderAt(cur, paperId, p.id, spot, { minor }); if (nx !== cur) { cur = nx; n++; }
  }
  return { st: cur, n };
}
/** 这一段这个声部纸头手选的谱号（纸开头那一处的谱号记号；没有 = null = 自动 / 大谱表）。 */
export function headClefOf(tokens: Token[] | undefined): ClefName | null {
  if (!tokens) return null;
  const spot = headerSpot(tokens, 0);
  for (let i = spot.a; i < spot.b; i++) { const t = tokens[i]; if (t.kind === "clef") return t.clef; }
  return null;
}
/** 换掉一张纸的 looks（空的条目、空的表都不留）。 */
export function withLooks(p: PaperSeg, looks: Record<string, PartLook>): PaperSeg {
  const clean = Object.fromEntries(Object.entries(looks).filter(([, v]) => v && (v.grand || v.autoOttava === false)));
  const { looks: _l, ...rest } = p;
  return Object.keys(clean).length ? { ...rest, looks: clean } : rest;
}
/** 这一段这个声部怎么画：grand / autoOttava（true = 默认 = 不存）。没变 = 原样（不多记一步撤销）。 */
export function setPaperLook(st: EditorState, paperId: string, partId: string, patch: { grand?: boolean; autoOttava?: boolean }): EditorState {
  const paper = st.song.papers.find((p) => p.id === paperId); if (!paper || !paper.tracks[partId]) return st;
  const cur = paper.looks?.[partId] ?? {}, nx: PartLook = { ...cur };
  if (patch.grand !== undefined) { if (patch.grand) nx.grand = true; else delete nx.grand; }
  if (patch.autoOttava !== undefined) { if (patch.autoOttava) delete nx.autoOttava; else nx.autoOttava = false; }
  if (!!nx.grand === !!cur.grand && (nx.autoOttava === false) === (cur.autoOttava === false)) return st;
  return { ...st, song: { ...st.song, papers: st.song.papers.map((p) => (p.id === paperId ? withLooks(p, { ...(p.looks ?? {}), [partId]: nx }) : p)) } };
}
// 谱头面板谱号那一格现在是什么（clefChoiceOf）：第 17 条 17-1 起在 src/look（「没写 = 不是大谱表」的读法只在那里）。
/** 选谱号（v0.16.88，user 11-09「可以高音低音grand用户每个sheet选」「一开始是auto」）：一个谱号 = 纸头写一个谱号记号；自动 / 大谱表 = 纸头不写谱号记号。一步撤销。 */
export function setClefChoice(st: EditorState, paperId: string, partId: string, choice: ClefChoice): EditorState {
  const paper = st.song.papers.find((p) => p.id === paperId), toks = paper?.tracks[partId]; if (!paper || !toks) return st;
  const s1 = setHeaderAt(st, paperId, partId, headerSpot(toks, 0), { clef: choice === "auto" || choice === "grand" ? null : choice });
  return setPaperLook(s1, paperId, partId, { grand: choice === "grand" });
}

/** 删一个中途的记号（谱头的删不掉）。 */
export function deleteMark(st: EditorState, i: number): EditorState {
  const t = tr(st)[i];
  if (!t || !isMark(t) || i < headLen(tr(st))) return st;
  const nt = tr(st).slice(); nt.splice(i, 1);
  return next(st, nt, { caret: i < st.caret ? st.caret - 1 : st.caret, sel: null });
}

/** 「−」：写的时候 = 刚写的那个音加一份它写入时的单位（先吃后面紧挨着的休止，不够才推；v0.10.5）；中间隔着小节线 = 新开一个 tie 着的同音。
 *  half = pad 的「/2」开着：加**半份**（八分 + 半份 = 附点八分；接着再写一个减半的音 = 附点八分 + 十六分，凑满两份原来的）。
 *  只选了一个音 = 长一步（一步 = 长短旋钮现在那一档）；选了好几个 = 不动（整组改时值在选区条里）。 */
export function extend(st: EditorState, half = false): EditorState {
  const one = singleSel(st);
  if (one >= 0) return resizeSingle(st, one, unitDur(st.input));
  if (st.sel) return st;
  const tokens = tr(st);
  // 目标 = 本次输入记录里最后一个音（还在的话），否则光标前最近的音 / 休止
  let target = -1, unit = unitDur(st.input), fromLog = false;
  for (let k = st.log.length - 1; k >= 0 && target < 0; k--) {
    const e = st.log[k], i = indexOfId(tokens, e.id);
    if (i < 0) continue;
    target = i;
    // 单位 = 这个音写入时的那一笔（ins / fill / tie）记下的；最后一笔是「−」就往回找它
    for (let q = k; q >= 0; q--) { const f = st.log[q]; if (f.id === e.id && f.k !== "ext") { unit = f.unit; fromLog = true; break; } }
  }
  if (target < 0) target = currentIndex(st);
  if (target < 0) return st;
  const t = tokens[target] as Timed;
  const by = half && fromLog ? unit / 2 : unit;   // 没有记录可查时 unit 已是当前单位（「/2」挪短过），不再折半
  // 目标和光标之间有小节线 → 新开 tie 音（休止跨小节就再写一个休止）
  const barBetween = tokens.slice(target + 1, st.caret).some((x) => x.kind === "bar");
  if (barBetween) {
    const id = st.nextId;
    const tok: Timed = t.kind === "note" ? { kind: "note", id, pitch: t.pitch, dur: by, lyric: null, tie: true } : { kind: "rest", id, dur: by };
    const o = overwriteInsert(tokens, st.caret, tok);
    return next(st, o.tokens, { caret: o.at + 1, nextId: id + 1, log: [...st.log, { k: "tie", id, unit }] });
  }
  const d = t.dur + by;
  if (!validDur(d)) return st;
  const e = eatRests(tokens, target + 1, by), nt = [...tokens.slice(0, target), { ...t, dur: d } as Token, ...e.keep, ...tokens.slice(e.end)];
  return next(st, nt, { log: [...st.log, { k: "ext", id: t.id, by, ...(e.got ? { ate: e.got } : {}) }] });   // 吃掉的休止都在光标后面：光标不用挪
}

/** 退格：只选了一个音 = 短一步（v0.10.5；user「不，我说的就是退格，不过在这个context下面可以改图标」）；选了好几个 = 删选中；
 *  写的时候 = 撤回本次输入记录的最后一笔（写的时候吃掉的休止原样放回去，后面不挪），记录空了就删光标前一个 token。 */
export function backspace(st: EditorState): EditorState {
  const one = singleSel(st);
  if (one >= 0) return resizeSingle(st, one, -unitDur(st.input));
  if (st.sel) return fillSel(st, { kind: "rest" });   // 选了好几个 = 换成一样长的休止（后面不挪；想合拢 = Delete）
  const tokens = tr(st);
  while (st.log.length) {
    const e = st.log[st.log.length - 1], log = st.log.slice(0, -1), i = indexOfId(tokens, e.id);
    if (i < 0) { st = { ...st, log }; continue; }   // 记录里的东西已经不在了（别处删过）：跳过这笔
    const nt = tokens.slice();
    if (e.k === "ext") { const t = nt[i] as Timed; nt[i] = { ...t, dur: t.dur - e.by }; if (e.ate) nt.splice(i + 1, 0, { kind: "rest", id: st.nextId, dur: e.ate } as Token); return next(st, nt, { log, ...(e.ate ? { nextId: st.nextId + 1 } : {}) }); }
    if (e.k === "fill") { const t = nt[i] as NoteTok; nt[i] = { ...t, pitch: null }; return next(st, nt, { log, caret: i }); }
    if (e.k === "ins" && e.ate) { nt[i] = { kind: "rest", id: nt[i].id, dur: e.ate } as Token; return next(st, nt, { log, caret: i }); }   // 写的时候吃掉了休止 = 放回去（后面不挪）
    nt.splice(i, 1);                                // ins / tie：删掉那个 token
    return next(st, nt, { log, caret: i < st.caret ? st.caret - 1 : st.caret });
  }
  if (st.caret <= headLen(tokens)) return st;   // 谱头删不掉
  // 光标前最近的音 / 休止 / 手动小节线（中间隔着的不占时值的记号留着）。
  // v0.10.7（user 2026-10-10 选「留休止」：光标下 ⌫ 删一个音 = 留一样长的休止，后面不挪，和写音覆盖休止对称；想合拢 = Delete）：
  //   音 → 一样长的休止、光标退到它前面（接着按 = 接着往前改；接着写 = 覆盖它）；人插的「|」照旧删掉（不占时值）。
  //   休止 → 按键盘那一档（长短旋钮）一步一步删、后面的往前合拢；剩的不到一步 = 整个删掉（v0.10.19，user「backspace: remove the note or the mute.
  //   perhaps for mute backspace removes it by step duration of the keyboard. or the minimal mute left?」；v0.10.17 是一下整个删掉，更早是光标挪过它、永远删不掉）。
  let i = st.caret - 1; while (i >= headLen(tokens) && !stopTok(tokens[i])) i--;
  if (i < headLen(tokens)) return st;
  const t = tokens[i];
  if (t.kind === "note") { const nt = tokens.slice(); nt[i] = { kind: "rest", id: t.id, dur: t.dur } as Token; dropTieAfter(nt, i); return next(leave(st), nt, { caret: i }); }
  if (t.kind === "rest") {
    const step = unitDur(st.input), nt = tokens.slice();
    if (t.dur > step + 1e-6) { nt[i] = { ...t, dur: t.dur - step }; return next(leave(st), nt, {}); }   // 短一步，光标还在它后面（接着按 = 接着删）
  }
  const nt = tokens.slice(); nt.splice(i, 1);   // 休止（剩的不到一步）/「|」：删掉
  return afterDelete(st, nt, { caret: st.caret - 1 });
}
export function deleteForward(st: EditorState): EditorState {
  if (st.sel) return deleteSel(st);
  if (st.caret >= tr(st).length) return st;
  const toks = tr(st); let i = st.caret; while (i < toks.length && !stopTok(toks[i])) i++;   // 同退格：只删音 / 休止 / 小节线
  if (i >= toks.length) return st;
  const nt = toks.slice(); nt.splice(i, 1);
  return afterDelete(leave(st), nt, { caret: st.caret });
}

// ── 输入状态（写的时候改的是下一个音） ────────────────────────────────

/** 长短基线直接设成这么长（pad 的长短旋钮 / 滚轮、/2）。带附点的档不连音：连音顺手去掉（说一句归宿主）。 */
export function setLen(st: EditorState, len: number): EditorState {
  if (!(len > 0) || !Number.isInteger(len)) return st;
  return { ...st, input: { ...st.input, len, tuplet: lenShape(len)?.dotted ? 0 : st.input.tuplet } };
}
/** 光标这里（这个声部、光标处的拍号）长短旋钮上的档（短 → 长）。 */
export function lenStepsAt(st: EditorState): number[] {
  const t = timeAt(tr(st), st.sel ? st.sel.from : st.caret);
  return lenSteps(t.beats, t.beatType);
}
/** 长短 = 输入档位（接下来写的长短；沿光标这里的档走一档，不在表上 = 往那个方向最近的一档；到头不动）。有选区也一样——
 *  整组改时值 = 选区菜单 scaleSelDur / setSelDur；2026-10-08 user「移调转调和长度以及其他的操作不要用keyboard，而是一个小的上下文菜单」。 */
export function shorter(st: EditorState): EditorState {
  const n = stepLen(lenStepsAt(st), st.input.len, -1); return n === null ? st : setLen(st, n);
}
export function longer(st: EditorState): EditorState {
  const n = stepLen(lenStepsAt(st), st.input.len, 1); return n === null ? st : setLen(st, n);
}
/** 选区菜单「÷2 / ×2」：选中的音 / 休止都乘这个数（超出全音符 / 三十二分的那个不动）。 */
export function scaleSelDur(st: EditorState, f: 0.5 | 2): EditorState { return mapSelDur(st, (d) => d * f); }
/** 附点（选区那一排微调，v0.10.1）：选中的都带附点 = 都去掉；否则不带附点的普通时值都加上（连音等别的时值不动）。 */
export function toggleSelDot(st: EditorState): EditorState {
  if (!st.sel) return st;
  const plain = (d: number) => { for (let k = 0; k <= 6; k++) if (d === WHOLE / 2 ** k) return true; return false; };
  const timed = tr(st).slice(st.sel.from, st.sel.to).filter(isTimed), dotted = (d: number) => d % 3 === 0 && plain((d * 2) / 3);
  const allDotted = timed.length > 0 && timed.every((t) => dotted(t.dur));
  return mapSelDur(st, (d) => (allDotted ? (d * 2) / 3 : plain(d) ? d * 1.5 : d));
}
/** 连音：设成 0 / 3 / 5 / 6 / 7（锁定式；候选由界面弹）。 */
export function setTuplet(st: EditorState, n: InputState["tuplet"]): EditorState { return n && lenShape(st.input.len)?.dotted ? st : { ...st, input: { ...st.input, tuplet: n } }; }   // 带附点的档不连音（旋钮上那一列灰着）
/** ♯ / ♭ Shift：关 → 一次；一次且 350 ms 内再点 → 锁；其余 → 关。有选中 = 选中的音直接升降半音。 */
export function tapAcc(st: EditorState, acc: Exclude<Acc, 0>, now: number): EditorState {
  if (st.sel) return mapSelPitch(st, (p) => alterBy(p, acc));
  const i = st.input, l = latchDown({ ...LATCH_OFF, mode: i.acc === acc ? i.accMode : "off", at: i.accAt }, now);   // 换了一种升降 = 从头算（off → once）
  return { ...st, input: { ...i, acc: l.mode === "off" ? 0 : acc, accMode: l.mode, accAt: now } };
}
/** 直接设升降 Shift 的状态（pad 升降键按住 / 滑着换的时候用；accAt 不动，连点判定照旧）。 */
export function setAccState(st: EditorState, acc: Acc, mode: InputState["accMode"]): EditorState {
  const i = st.input;
  return i.acc === acc && i.accMode === mode ? st : { ...st, input: { ...i, acc: mode === "off" ? 0 : acc, accMode: mode === "off" || acc === 0 ? "off" : mode } };
}
/** 「1=」：只管输入（user「after you change the 1=???, the original inputted note should not be changed」）。 */
export function setInputKey(st: EditorState, fifths: number): EditorState { return { ...st, input: { ...st.input, inputScale: inputScaleOf(st), inputFifths: Math.max(-7, Math.min(7, fifths)), inputAuto: false } }; }   // 拨 1= = 手动（调式接着用现在的）
/** pad 的调式：只管 pad 上排哪些音。 */
export function setInputScale(st: EditorState, id: string): EditorState {
  if (id === "auto") return { ...st, input: { ...st.input, inputAuto: true } };   // 「跟谱（自动）」那一档
  return { ...st, input: { ...st.input, inputFifths: inputKey(st), inputScale: id, inputAuto: false } };   // 选调式 = 手动（调先定在现在跟着的那个）
}

// ── 改（选中） ──────────────────────────────────────────────────────────

function firstNoteIn(st: EditorState): number {
  if (!st.sel) return -1;
  for (let i = st.sel.from; i < st.sel.to; i++) if (tr(st)[i].kind === "note") return i;
  return -1;
}
/** 选中的音 / 休止全部改成长短旋钮现在那一档（选区菜单「都改成 ♪」；连音跟 pad 现在的连音设置）。 */
export function setSelDur(st: EditorState): EditorState {
  const d = unitDur(st.input);
  return mapSelDur(st, () => d);
}
function mapSelDur(st: EditorState, f: (d: number) => number): EditorState {
  if (!st.sel) return st;
  const nt = tr(st).slice(); let changed = false;
  for (let i = st.sel.from; i < st.sel.to; i++) { const t = nt[i]; if (!isTimed(t)) continue; const d = f(t.dur); if (validDur(d)) { nt[i] = { ...t, dur: d }; changed = true; } }
  return changed ? next(st, nt) : st;
}
function mapSelPitch(st: EditorState, f: (p: Pitch) => Pitch): EditorState {
  if (!st.sel) return st;
  const nt = tr(st).slice();
  for (let i = st.sel.from; i < st.sel.to; i++) { const t = nt[i]; if (t.kind === "note") nt[i] = withPitches(t, (t.pitch ? allPitches(t) : [effectivePitch(nt, i)]).map(f)); }
  return next(st, nt);
}
function deleteSel(st: EditorState): EditorState {
  if (!st.sel) return st;
  const nt = tr(st).slice(); nt.splice(st.sel.from, st.sel.to - st.sel.from);
  return afterDelete(st, nt, { sel: null, caret: st.sel.from, log: [] });
}

/** 改音高（↑↓ 一级 / Shift 半音 / Alt 八度）：有选中 = 全部选中；写的时候 = 光标前那个音。 */
function mapTargetPitch(st: EditorState, f: (p: Pitch, fifths: number) => Pitch): EditorState {
  if (st.sel) { const from = st.sel.from; return mapSelPitch(st, (p) => f(p, keyAt(tr(st), from))); }
  const i = currentIndex(st);
  if (i < 0 || tr(st)[i].kind !== "note") return st;
  const nt = tr(st).slice(), t = nt[i] as NoteTok; nt[i] = withPitches(t, (t.pitch ? allPitches(t) : [effectivePitch(nt, i)]).map((p) => f(p, keyAt(tr(st), i))));
  return next(st, nt);
}
export const stepTarget = (st: EditorState, steps: number) => mapTargetPitch(st, (p, k) => stepBy(p, steps, k));
export const alterTarget = (st: EditorState, d: number) => mapTargetPitch(st, (p, k) => transposeSemis(p, d, k));   // 按调拼写（E 升半音 = F）
export const octaveTarget = (st: EditorState, d: number) => mapTargetPitch(st, (p) => octaveBy(p, d));

// ── 移调 / 转调（选中的一段） ──────────────────────────────────────────
// user「然后很快我需要框选和整体移调转调」「框选 + 整体移调 / 转调 也先做」。

/** 移调：选中的音整体移几个半音，按各自所在的调重新拼写；调号不动。 */
export function transposeSel(st: EditorState, semis: number): EditorState {
  if (!st.sel || !semis) return st;
  const nt = tr(st).slice();
  for (let i = st.sel.from; i < st.sel.to; i++) { const t = nt[i]; if (t.kind === "note" && t.pitch) { const k = keyAt(tr(st), i); nt[i] = movePin(withPitches(t, allPitches(t).map((p) => transposeSemis(p, semis, k))), (p) => transposeSemis(p, semis, k)); } }
  return next(st, nt);
}
/** 按调号拼写（选中的一段）：调内的音换成调号里的写法，调外的不动；音高不变（已经写下的谱用它收拾，比如五个升号的调里全写成降号的）。 */
export function respellSel(st: EditorState): EditorState {
  if (!st.sel) return st;
  const nt = tr(st).slice(); let changed = false;
  for (let i = st.sel.from; i < st.sel.to; i++) {
    const t = nt[i]; if (t.kind !== "note" || !t.pitch) continue;
    const k = keyAt(tr(st), i), ps = allPitches(t), qs = ps.map((p) => keySpell(p, k));
    if (qs.some((q, j) => q !== ps[j])) { nt[i] = withPitches(t, qs); changed = true; }
  }
  return changed ? next(st, nt) : st;
}
/** 转调：选中的一段从开头生效的调转到 toFifths——音按两个主音之间的音程挪（就近方向，拼写关系不变），
 *  选中开头的调号改成新调（旁边已有调号 = 改它；从歌开头选 = 改谱头），选中后面插回原来的调（后面本来就有调号的不插）；
 *  选中里面的调号跟着一起挪。选中保持在挪过的那一段上。 */
export function modulateSel(st: EditorState, toFifths: number): EditorState {
  if (!st.sel) return st;
  const { from, to } = st.sel, old = tr(st), f0 = keyAt(old, from), df = toFifths - f0;
  if (!df) return st;
  const { steps, semis } = keyInterval(f0, toFifths);
  const wrap = (f: number) => (f > 7 ? f - 12 : f < -7 ? f + 12 : f);   // 超出 ±7 用等音调
  const nt = old.slice();
  for (let i = from; i < to; i++) {
    const t = nt[i];
    if (t.kind === "note" && t.pitch) nt[i] = movePin(withPitches(t, allPitches(t).map((p) => transposeInterval(p, steps, semis))), (p) => transposeInterval(p, steps, semis));
    else if (t.kind === "key") nt[i] = { ...t, fifths: wrap(t.fifths + df) };
  }
  let nextId = st.nextId;
  // 后面：插回原来的调（后面连着的记号里已有调号 = 它自己说了算）
  if (to < nt.length) {
    let hasKey = false; for (let i = to; i < nt.length && isMark(nt[i]); i++) if (nt[i].kind === "key") hasKey = true;
    let after = toFifths; for (let i = from; i < to; i++) { const t = nt[i]; if (t.kind === "key") after = t.fifths; }   // 选中末尾生效的新调
    const back = keyAt(old, to), backMinor = keyMinorAt(old, to);
    if (!hasKey && back !== after) nt.splice(to, 0, { kind: "key", id: nextId++, fifths: back, ...(backMinor ? { mode: "minor" as const } : {}) });
  }
  // 开头：旁边连着的记号里有调号 = 改它，否则插一个
  let a = from; while (a > 0 && isMark(nt[a - 1])) a--;
  let b = from; while (b < nt.length && isMark(nt[b])) b++;
  let shift = 0, keyIdx = -1;
  for (let i = a; i < b; i++) if (nt[i].kind === "key") keyIdx = i;
  if (keyIdx >= 0 && keyIdx < from) nt[keyIdx] = { ...(nt[keyIdx] as KeyTok), fifths: toFifths };
  else if (keyIdx < 0) { nt.splice(from, 0, { kind: "key", id: nextId++, fifths: toFifths, ...(keyMinorAt(old, from) ? { mode: "minor" as const } : {}) }); shift = 1; }   // 转调不换大小调（a 小调转到 b 小调）
  const sel = { from: from + shift, to: to + shift };
  // 收尾：按挪完之后各自所在的调简化拼写（选中里的调号会被换成等音调，按音程挪的拼法可能和它对不上）
  for (let i = sel.from; i < sel.to; i++) {
    const t = nt[i]; if (t.kind !== "note" || !t.pitch) continue;
    const k = keyAt(nt, i), ps = allPitches(t), qs = ps.map((q) => keySpell(q, k));
    if (qs.some((q, n) => q !== ps[n])) nt[i] = withPitches(t, qs);
  }
  return next({ ...st, nextId }, nt, { sel, caret: sel.to });
}

// ── 整段 / 整首移调转调（v0.9.33；user 2026-10-09「杂事记账：段级别和工程级别的整体移调转调」→ 10-10「小件做」） ──────────

/** 等音调里挑升降号少的（±6 平手 = 跟 raw 的号）。 */
function plainKey(raw: number): number {
  const r = ((raw % 12) + 12) % 12, c = [r, r - 12].filter((f) => f >= -7 && f <= 7);
  return c.reduce((a, b) => (Math.abs(b) < Math.abs(a) || (Math.abs(b) === Math.abs(a) && Math.sign(b) === Math.sign(raw)) ? b : a));
}
/** 参照调 = 范围里第一张纸开头、最上面那位在场歌手那一行的调号（同速度记号的规矩）。 */
export function scopeKey(song: Song, paperIds: readonly string[]): number {
  const paper = song.papers.find((p) => p.id === paperIds[0]); if (!paper) return 0;
  const owner = tempoOwner(song, paper), toks = owner ? paper.tracks[owner] ?? [] : [];
  return keyAt(toks, toks.length ? headLen(toks) : 0);
}
/** 移调 semis 个半音之后，参照调变成哪个（升降号少的写法）。 */
export const keyAfterSemis = (f0: number, semis: number): number => (semis % 12 === 0 ? f0 : plainKey(f0 + 7 * semis));   // 挪八度 = 调号不变
/** 几张纸上所有声部一起移调 / 转调。how = { semis }：整体挪几个半音（调号跟着挪，取升降号少的写法；±12 = 挪八度、调号不变）；
 *  { toFifths }：参照调转到这个调（音按两个主音之间的音程挪，就近方向）。范围里每个调号（谱头的、中途的）挪同样的量，
 *  音按同一个音程挪（拼写关系不变），挪完按各自的调号简化拼写。skip = 不动的声部（台上固定敲一个键的：谱上的音高不拿来出声）。
 *  只改音高和调号：不插不删 token，光标 / 选区原样；歌词、记号、谱号、八度线不动。 */
export function transposePapers(st: EditorState, paperIds: readonly string[], how: { semis: number } | { toFifths: number }, skip?: ReadonlySet<string>): EditorState {
  const f0 = scopeKey(st.song, paperIds);
  let f1: number, steps: number, semis: number;
  if ("semis" in how) {
    if (!how.semis) return st;
    f1 = keyAfterSemis(f0, how.semis);
    const iv = keyInterval(f0, f1), rem = how.semis - iv.semis;   // rem = 12 的倍数（keyInterval 取就近方向）
    steps = iv.steps + (7 * rem) / 12; semis = how.semis;
  } else {
    f1 = how.toFifths; ({ steps, semis } = keyInterval(f0, f1));
    if (f1 === f0) return st;
  }
  const df = f1 - f0, want = new Set(paperIds);
  let changed = false;
  const papers = st.song.papers.map((paper) => {
    if (!want.has(paper.id)) return paper;
    const tracks: Record<string, Token[]> = {};
    for (const [pid, toks] of Object.entries(paper.tracks)) {
      if (skip?.has(pid)) { tracks[pid] = toks; continue; }
      const nt = toks.map((t): Token => {
        if (t.kind === "key") return df ? { ...t, fifths: plainKey(t.fifths + df) } : t;
        if (t.kind === "note" && t.pitch) return movePin(withPitches(t, allPitches(t).map((p) => transposeInterval(p, steps, semis))), (p) => transposeInterval(p, steps, semis));
        return t;
      });
      if (df) for (let i = 0; i < nt.length; i++) {   // 按挪完之后各自的调号简化拼写（挪八度不动拼写）（调号换成了等音调时，按音程挪的拼法可能和它对不上）
        const t = nt[i]; if (t.kind !== "note" || !t.pitch) continue;
        const k = keyAt(nt, i), ps = allPitches(t), qs = ps.map((q) => keySpell(q, k));
        if (qs.some((q, n) => q !== ps[n])) nt[i] = withPitches(t, qs);
      }
      if (nt.some((t, i) => t !== toks[i])) changed = true;
      tracks[pid] = nt;
    }
    return { ...paper, tracks };
  });
  return changed ? { ...st, song: { ...st.song, papers } } : st;
}

// ── 光标与选中 ──────────────────────────────────────────────────────────

/** 放光标（= 写）：清选中、清本次输入记录。 */
export const setCaret = (st: EditorState, caret: number): EditorState =>
  ({ ...leave(st), sel: null, caret: Math.max(headLen(tr(st)), Math.min(tr(st).length, caret)), lead: undefined });
/** 光标放到这条 track 尾巴后面补齐的淡色小节里（v0.10.6）：lead = 离尾巴多少 tick（点的那个小节的开头）；0 = 就是尾巴。 */
export const setCaretLead = (st: EditorState, lead: number): EditorState => { const c = setCaret(st, tr(st).length); return lead > 1e-6 ? { ...c, lead } : c; };
/** 这条 track 尾巴在小节里走到哪了 + 那里的小节长（同排版：拍号 / 人插的「|」/ 写满自动换；拍号中途变 = 没写完的小节就此结束）。 */
function barPosAtEnd(tokens: Token[]): { inBar: number; len: number } {
  let len = (DEFAULT_TIME.beats * WHOLE) / DEFAULT_TIME.beatType, inBar = 0;
  for (const t of tokens) {
    if (t.kind === "time") { inBar = 0; len = (t.beats * WHOLE) / t.beatType; }
    else if (t.kind === "bar") inBar = 0;
    else if (isTimed(t)) { inBar += t.dur; while (inBar >= len - 1e-6) inBar -= len; if (inBar < 1e-6) inBar = 0; }
  }
  return { inBar, len };
}
/** 在第 i 个 token 前面写音高 p，谱上要画的临时记号（v0.10.23「弹」的鬼音符用；user「鬼音符应该按照对应的谱号和临时升降号来显示升降号。和对应的真音符要一致」）：
 *  和排版（engrave.ts unitsOf）同一个规矩——按调号 + 这一小节里前面同一个音级出现过的临时记号；每小节（自动 / 人插的小节线、换拍号、换调号）重新算；
 *  连音线连过来的、跨过小节线那后半截不算。返回要画的 alter（0 = 还原号）；不用画 = null。 */
export function shownAccAt(tokens: Token[], i: number, p: Pitch): number | null {
  let len = (DEFAULT_TIME.beats * WHOLE) / DEFAULT_TIME.beatType, inBar = 0, fifths = 0, acc = new Map<string, number>();
  for (let k = 0; k < Math.min(i, tokens.length); k++) {
    const t = tokens[k];
    if (t.kind === "key") { fifths = t.fifths; acc = new Map(); continue; }
    if (t.kind === "time") { len = (t.beats * WHOLE) / t.beatType; inBar = 0; acc = new Map(); continue; }
    if (t.kind === "bar") { inBar = 0; acc = new Map(); continue; }
    if (!isTimed(t)) continue;
    if (inBar >= len - 1e-6) { inBar = 0; acc = new Map(); }   // 上一个音正好填满这一小节
    if (t.kind === "note" && !t.tie) for (const q of allPitches(t)) { const key = `${q.step}${q.octave}`, cur = acc.has(key) ? acc.get(key)! : keyAlter(q.step, fifths); if (q.alter !== cur) acc.set(key, q.alter); }
    inBar += t.dur;
    if (inBar > len + 1e-6) { while (inBar > len + 1e-6) inBar -= len; acc = new Map(); }   // 跨过了自动小节线：新的一小节从头算
  }
  if (inBar >= len - 1e-6) acc = new Map();
  const key = `${p.step}${p.octave}`, cur = acc.has(key) ? acc.get(key)! : keyAlter(p.step, fifths);
  return p.alter === cur ? null : p.alter;
}
/** 写之前把 lead 落成休止：先补满尾巴所在的小节，再一小节一个（整小节休止），最后剩的一截。光标在新休止后面。 */
export function materializeLead(st: EditorState): EditorState {
  const lead = st.lead; if (!lead || st.sel || st.caret !== tr(st).length) return st.lead ? { ...st, lead: undefined } : st;
  const tk = tr(st).slice(), { inBar, len } = barPosAtEnd(tk); let left = lead, id = st.nextId;
  let piece = inBar > 0 ? Math.min(left, len - inBar) : Math.min(left, len);
  while (left > 1e-6) { if (!validDur(piece)) break; tk.push({ kind: "rest", id: id++, dur: piece } as Token); left -= piece; piece = Math.min(left, len); }
  return next(st, tk, { caret: tk.length, nextId: id });
}
/** 选中一段（= 改）。 */
export function select(st: EditorState, from: number, to: number): EditorState {
  const n = tr(st).length, a = Math.max(headLen(tr(st)), Math.min(from, to)), b = Math.min(n, Math.max(from, to));
  if (b <= a) return setCaret(st, a);
  return { ...leave(st), sel: { from: a, to: b }, caret: b, lead: undefined };
}
/** ←→：有选中 = 收成左 / 右边的光标；没有 = 挪光标。 */
/** 光标的落脚点（2026-10-08，user「多个非音记号会影响步进吗」「写音和符号：嗯简化的心智模型好」「手动的「|」：属于写音层…同意」）：
 *  ← → 只停在音 / 休止 / 手动小节线后面（和谱头后面）；不占时值的记号（力度、渐强渐弱、调号 / 拍号 / 速度、句号）挂在后面那个音上，不单独占一步。
 *  落下来的位置在那些记号前面（在那儿写的新音 = 前一个状态里的，记号还跟着原来那个音）；刚插完记号，光标在记号后面（接着写的音在记号里，flow 照旧）。 */
const stopTok = (t: Token) => isTimed(t) || t.kind === "bar";
export function moveCaret(st: EditorState, d: number): EditorState {
  const one = singleSel(st);
  if (one >= 0) {   // 改一个音：← → 换到前一个 / 后一个音（继续在改；v0.10.5）；到头 = 不动
    const tk = tr(st); let j = one;
    do j += d < 0 ? -1 : 1; while (j >= headLen(tk) && j < tk.length && !isTimed(tk[j]));
    return j >= headLen(tk) && j < tk.length ? { ...select(st, j, j + 1), input: st.input } : st;
  }
  if (st.sel) return setCaret(st, d < 0 ? st.sel.from : st.sel.to);
  const toks = tr(st), h = headLen(toks);
  let c = st.caret;
  for (let n = 0; n < Math.abs(d); n++) {
    if (d < 0) {
      let i = c - 1; while (i >= h && !stopTok(toks[i])) i--;   // 光标前最近的音 / 小节线
      if (i < h) { c = h; break; }
      let j = i - 1; while (j >= h && !stopTok(toks[j])) j--;   // 再往前一个落脚点
      c = j < h ? h : j + 1;
    } else {
      let i = c; while (i < toks.length && !stopTok(toks[i])) i++;
      c = i < toks.length ? i + 1 : toks.length;
    }
  }
  return setCaret(st, c);
}
/** 删音之后：不再管任何音的力度记号 / 渐强渐弱「湮灭」（2026-10-08，user「大批量删音的时候会不会堆一堆强度符号…p f删第二个音，会变成，你觉得是p还是f?」）：
 *  两个力度记号之间一个音都没有 = 前面那个不管任何音，去掉，留后面那个（p A f B C 删掉 A、B → 留 f，C 本来就在 f 下面）；
 *  渐强渐弱和它的终点（下一个力度记号 / 下一个渐强渐弱 / 谱尾）之间一个音都没有 = 去掉。返回去掉了几个、各在哪（下标，按原来的串）。 */
export function annihilate(tokens: Token[], before?: readonly Token[]): { tokens: Token[]; removed: number[] } {
  const drop = new Set<number>();
  let lastDyn = -1, timedSince = true;
  tokens.forEach((t, i) => {
    if (isTimed(t)) { timedSince = true; return; }
    if (t.kind === "dyn") { if (lastDyn >= 0 && !timedSince) drop.add(lastDyn); lastDyn = i; timedSince = false; }
  });
  tokens.forEach((t, i) => {
    if (t.kind !== "hairpin") return;
    for (let j = i + 1; j < tokens.length; j++) { const u = tokens[j]; if (isTimed(u)) return; if (u.kind === "dyn" || u.kind === "hairpin") break; }
    drop.add(i);
  });
  // 踏板（11-1，设计稿第 6 节「踩下和抬起之间一个音都没有 = 湮灭」）：同一种踏板，踩下 / 换踏板后面没隔一个音就抬起 = 那个踩下两个一起去掉、换踏板只去掉换（抬起留着）；
  //   踩下 / 换踏板后面没隔一个音又换 = 后面那个换去掉（刚踩下就换，什么都不改）。抬起后面没隔音就踩下 = 等于换踏板，有意义，不动。
  //   只管「这一下删音删出来的」：给了 before（删之前的串）且那两个记号之间原来隔着音、现在没了，才湮灭——本来就挨着的（别家谱读进来的、手写的）不碰，
  //   挪记号（moveMark 不给 before）也不碰。踏板记号各自的意思是写明的（踩下 / 抬起 / 换踏板），改一个不许顺手改掉别的（设计第 13 节，user 11-12「踏板不能只写switch而是写清楚上下这样才鲁棒」）
  const posBefore = before ? new Map(before.map((t, k) => [t.id, k] as const)) : null;
  const hadNoteBetween = (a: Token, b: Token): boolean => { if (!posBefore || !before) return false; const x = posBefore.get(a.id), y = posBefore.get(b.id); return x !== undefined && y !== undefined && before.slice(x + 1, y).some(isTimed); };
  if (posBefore) tokens.forEach((t, i) => {
    if (t.kind !== "pedal" || t.act === "up" || drop.has(i)) return;
    for (let j = i + 1; j < tokens.length; j++) {
      const u = tokens[j]!; if (isTimed(u)) return;
      if (u.kind !== "pedal" || u.which !== t.which || drop.has(j)) continue;
      if (!hadNoteBetween(t, u)) return;   // 本来就挨着（不是这一下删出来的）：不动
      if (u.act === "up") { drop.add(i); if (t.act === "down") drop.add(j); return; }
      if (u.act === "change") { drop.add(j); continue; }
      return;   // 又一个踩下（不起作用的）：留着、画灰
    }
  });
  if (!drop.size) return { tokens, removed: [] };
  return { tokens: tokens.filter((_, i) => !drop.has(i)), removed: [...drop].sort((x, y) => x - y) };
}
/** 删了东西之后统一收尾：湮灭 + 光标跟着往回挪（被去掉的在光标前面的那些）。 */
function afterDelete(st: EditorState, nt: Token[], over: Partial<EditorState>): EditorState {
  const a = annihilate(nt, tr(st)), caret = (over.caret ?? st.caret) - a.removed.filter((k) => k < (over.caret ?? st.caret)).length;
  return next(st, a.tokens, { ...over, caret });
}
/** 长按拖力度记号 / 渐强渐弱（2026-10-08 Opus 5.5；user 批「力度和渐强渐弱能长按拖动」）：下标 from 的记号挪到下标 before 那个音（或休止）前面 = 从那个音起。
 *  力度放在那儿已有的渐强渐弱前面（「mp <」的顺序），渐强渐弱放最后；挪完湮灭——落到已经有力度记号的音上 = 挪过去的那个算数、原来那个去掉。
 *  removed = 湮灭掉了几个（调用方说一声）。没挪动（同一个音 / 不是这两种记号）= 原样。选区收掉，光标跟着同一个音。 */
export function moveMark(st: EditorState, from: number, before: number): { st: EditorState; removed: number } {
  const toks = tr(st), m = toks[from];
  if (!m || (m.kind !== "dyn" && m.kind !== "hairpin" && m.kind !== "groove" && m.kind !== "pedal") || !toks[before] || !isTimed(toks[before])) return { st, removed: 0 };   // 踏板（11-1）：长按拖 = 挪到那个音起
  const nt = toks.slice(); nt.splice(from, 1);
  let at = before - (before > from ? 1 : 0);   // 那个音现在的下标
  if (m.kind === "dyn") { let a = at; while (a > headLen(nt) && !isTimed(nt[a - 1]) && nt[a - 1].kind !== "bar") a--; for (let k = a; k < at; k++) if (nt[k].kind === "hairpin") { at = k; break; } }
  nt.splice(at, 0, m);
  if (nt.every((t, k) => t === toks[k])) return { st, removed: 0 };
  const c1 = st.caret - (st.caret > from ? 1 : 0), c2 = c1 + (c1 > at ? 1 : 0), a = annihilate(nt);
  return { st: next(st, a.tokens, { caret: c2 - a.removed.filter((k) => k < c2).length, sel: null }), removed: a.removed.length };
}
/** 力度记号挪到这一段（这张纸这条轨）最后一个音的后面 = 「到这里为止变到这个力度」（7-N，2026-11-12；user 新版 Once upon a Tale：军鼓滚到这张纸结束、后面没有音可以挂 fff）。
 *  出声这一头本来就认（dynLevels：终点后面没有音 = 取前一个音的结尾）；排版两种谱都画、MusicXML 往返还在、删音的湮灭不吃单独挂在最后的——2026-11-12 核过三处。
 *  放在最后一个音 / 休止后面那串记号的最后（这样那里原来有的力度记号被湮灭、挪过去的算数）；后面的小节线照旧在后面。只挪力度记号；已经在那儿 = 原样。 */
export function moveMarkToEnd(st: EditorState, from: number): { st: EditorState; removed: number } {
  const toks = tr(st), m = toks[from];
  if (!m || m.kind !== "dyn") return { st, removed: 0 };
  const nt = toks.slice(); nt.splice(from, 1);
  let last = -1; nt.forEach((t, k) => { if (isTimed(t)) last = k; });
  if (last < 0) return { st, removed: 0 };
  let at = last + 1; while (at < nt.length && (nt[at].kind === "dyn" || nt[at].kind === "hairpin")) at++;
  nt.splice(at, 0, m);
  if (nt.every((t, k) => t === toks[k])) return { st, removed: 0 };
  const c1 = st.caret - (st.caret > from ? 1 : 0), c2 = c1 + (c1 > at ? 1 : 0), a = annihilate(nt);
  return { st: next(st, a.tokens, { caret: c2 - a.removed.filter((k) => k < c2).length, sel: null }), removed: a.removed.length };
}
/** 这个力度记号是不是已经挂在这一段最后一个音后面（后面没有音 / 休止了）。 */
export const markAtEnd = (toks: readonly Token[], i: number): boolean => toks[i]?.kind === "dyn" && !toks.slice(i + 1).some(isTimed);
/** 渐强渐弱（手写的发夹）「变到」：把终点的力度写到这条发夹现在结束的地方（7-N 补，统筹 2026-11-12；user「怎么样在后面加一个符号？」）。
 *  终点 = 后面第一个力度记号 / 下一条发夹 / 这一段结尾（同 perform.ts hairpinEnd）。target：
 *  · 一档力度：结束在力度记号上 = 改它的值（changed）；结束在下一条发夹前 = 在那儿放一个（beforeHairpin）；结束在这一段结尾 = 挂在最后一个音后面（end，同「挪到这一段结尾」那一种）。
 *  · null = 走一档（没写终点的做法）：终点是挂在这一段结尾的力度记号 = 去掉它（removed）；终点是还管着后面音的力度记号 = 不动（blocked：去掉它会改到别的音，要用它自己的菜单）。
 *  不加新的存法：终点就是一个普通的力度记号。纯函数，一步。 */
export function setHairpinTarget(st: EditorState, i: number, target: Dyn | null): { st: EditorState; did: "changed" | "beforeHairpin" | "end" | "removed" | "none" | "blocked" } {
  const toks = tr(st), h = toks[i];
  if (!h || h.kind !== "hairpin") return { st, did: "none" };
  let j = i + 1; while (j < toks.length && toks[j]!.kind !== "dyn" && toks[j]!.kind !== "hairpin") j++;
  const endTok = j < toks.length ? toks[j]! : null;
  if (target === null) {
    if (!endTok || endTok.kind !== "dyn") return { st, did: "none" };
    if (!markAtEnd(toks, j)) return { st, did: "blocked" };
    const nt = toks.slice(); nt.splice(j, 1);
    return { st: next(st, nt, { caret: st.caret - (j < st.caret ? 1 : 0), sel: null }), did: "removed" };
  }
  if (endTok && endTok.kind === "dyn") return endTok.value === target ? { st, did: "none" } : { st: editMarkAt(st, j, { value: target }), did: "changed" };
  const nt = toks.slice(), dyn = { kind: "dyn", id: st.nextId, value: target } as Token;
  let at: number;
  if (endTok) at = j;   // 下一条发夹前面
  else { let last = -1; nt.forEach((t, k) => { if (isTimed(t)) last = k; }); at = last + 1; while (at < nt.length && (nt[at]!.kind === "dyn" || nt[at]!.kind === "hairpin")) at++; }
  nt.splice(at, 0, dyn);
  return { st: next(st, nt, { nextId: st.nextId + 1, caret: st.caret + (at < st.caret ? 1 : 0), sel: null }), did: endTok ? "beforeHairpin" : "end" };
}
/** 点力度记号 / 渐强渐弱的小菜单：改成别的力度 / 换方向；null = 删掉（光标跟着）。 */
export function editMarkAt(st: EditorState, i: number, change: { value: Dyn } | { dir: "cresc" | "dim" } | { ramp: boolean } | { style: string } | { amount: number } | { shift: boolean } | { nav: Exclude<NavWhat, "ending"> } | { nums: number[] } | { act: PedalTok["act"] } | null): EditorState {
  const toks = tr(st), m = toks[i];
  if (!m || (m.kind !== "dyn" && m.kind !== "hairpin" && m.kind !== "groove" && m.kind !== "nav" && m.kind !== "pedal")) return st;
  const nt = toks.slice();
  if (change === null) { nt.splice(i, 1); return next(st, nt, { caret: st.caret - (i < st.caret ? 1 : 0), sel: null }); }
  if (m.kind === "dyn" && "value" in change) { if (m.value === change.value) return st; nt[i] = { ...m, value: change.value }; return next(st, nt); }
  if (m.kind === "pedal" && "act" in change) { if (m.act === change.act) return st; nt[i] = { ...m, act: change.act }; return next(st, nt); }   // 踏板（11-1）：点它的小菜单换成踩下 / 抬起 / 换踏板
  if (m.kind === "dyn" && "ramp" in change) { if (!!m.ramp === change.ramp) return st; const { ramp: _r, ...rest } = m; nt[i] = change.ramp ? { ...rest, ramp: true } : rest; return next(st, nt); }
  if (m.kind === "hairpin" && "dir" in change) { if (m.dir === change.dir) return st; nt[i] = { ...m, dir: change.dir }; return next(st, nt); }
  if (m.kind === "nav" && "nav" in change && m.what !== "ending") { if (m.what === change.nav) return st; nt[i] = { ...m, what: change.nav }; return next(st, nt); }
  if (m.kind === "nav" && "nums" in change && m.what === "ending") { const nums = [...new Set(change.nums)].sort((a, b) => a - b); if (!nums.length || nums.join() === (m.nums ?? [1]).join()) return st; nt[i] = { ...m, nums }; return next(st, nt); }
  if (m.kind === "groove" && "shift" in change) { if (!!m.shift === change.shift) return st; const { shift: _s, ...rest } = m; nt[i] = change.shift ? { ...rest, shift: true } : rest; return next(st, nt); }
  if (m.kind === "groove" && "style" in change) { if (m.style === change.style) return st; nt[i] = { ...m, style: change.style }; return next(st, nt); }
  if (m.kind === "groove" && "amount" in change) { const a = Math.round(change.amount * 100) / 100; if ((m.amount ?? 1) === a) return st; const { amount: _a, ...rest } = m; nt[i] = a === 1 ? rest : { ...rest, amount: a }; return next(st, nt); }
  return st;
}
/** 符号模式的退格（2026-10-08，user「退格只删符号或者没符号的时候退一步，不删音符」）：
 *  ① 光标前面紧挨着的不占时值的记号（力度 / 渐强渐弱 / 句号 / 中途的调号拍号速度）→ 删最后一个；
 *  ② 没有 = 挂在光标前那个音上的力度 / 渐强渐弱 / 风格（紧挨在它前面），再是那个音身上的装饰，一次一个、从最外层开始：音内起伏 → 音头（强音 / 重音 / 突强 / 强后即弱）→ 保持 → 跳音 → 气声 → 出声的换气 → 呼吸 → 连线；
 *  ③ 都没有 = 光标往回一步。永远不删音。 */
export function symBackspace(st: EditorState): EditorState {
  if (st.sel) return st;
  const toks = tr(st), h = headLen(toks), i = st.caret - 1;
  if (i >= h && !stopTok(toks[i])) { const nt = toks.slice(); nt.splice(i, 1); return next(st, nt, { caret: st.caret - 1 }); }
  const t = toks[i];
  if (i >= h && t?.kind === "note") {
    const nt = toks.slice(), art = artOf(t);
    // 挂在这个音上的力度 / 渐强渐弱 / 风格（v0.7.27 起记号落在「光标前那个音」= 插在它前面）先删——user 2026-10-10「我早就想用退格删强度曲线了」
    const j = i - 1, mk = toks[j];
    if (j >= h && isPhraseMark(mk)) { nt.splice(j, 1); return next(st, nt, { caret: st.caret - 1 }); }
    const strip = (k: "slur") => { const { [k]: _x, ...rest } = t; return rest as NoteTok; };
    { const sw = swellOf(t); if (sw) { nt[i] = withArt(t, SWELL_ART[sw], false); return next(st, nt); } }   // 音内起伏（演奏法里，最外面那层先退）
    for (const a of ["roll", "arpeggio", "marcato", "accent", "stress", "unstress", "ghost", "sfz", "fp", "tenuto", "staccato", "whisper"] as Art[]) if (art.includes(a)) { nt[i] = withArt(t, a, false); return next(st, nt); }
    if (t.inhale) { const { inhale: _i, ...rest } = t; nt[i] = rest; return next(st, nt); }   // 出声的换气 → 变回静默的呼吸，再退一下才去掉逗号
    if (art.includes("breath")) { nt[i] = withArt(t, "breath", false); return next(st, nt); }
    if (t.slur) { nt[i] = strip("slur"); return next(st, nt); }
  }
  return moveCaret(st, -1);
}
/** Shift+←→：从光标（或已有选中）往一边扩一个 token。 */
export function extendSelection(st: EditorState, d: number): EditorState {
  if (!st.sel) return d < 0 ? select(st, st.caret - 1, st.caret) : select(st, st.caret, st.caret + 1);
  return d < 0 ? select(st, st.sel.from - 1, st.sel.to) : select(st, st.sel.from, st.sel.to + 1);
}
/** Shift+Home / Shift+End：从光标（或已有选中的另一头）选到开头 / 末尾（配 Home 就是全选）。 */
export function selectToEdge(st: EditorState, d: -1 | 1): EditorState {
  const n = tr(st).length;
  if (d < 0) return select(st, headLen(tr(st)), st.sel ? st.sel.to : st.caret);
  return select(st, st.sel ? st.sel.from : st.caret, n);
}
/** Esc：写 → 选中光标前那个 token（改）。 */
export function escape(st: EditorState): EditorState {
  if (st.sel) return st;
  return st.caret > headLen(tr(st)) ? select(st, st.caret - 1, st.caret) : st;
}

// ── 直接改（指针拖动 / 歌词） ─────────────────────────────────────────

export function setNote(st: EditorState, i: number, patch: Partial<Pick<NoteTok, "pitch" | "dur" | "lyric" | "hyph">>): EditorState {
  const t = tr(st)[i];
  if (!t || t.kind !== "note") return st;
  const nt = tr(st).slice(), merged: NoteTok = { ...t, ...patch };
  nt[i] = patch.pitch !== undefined && merged.pitch ? withPitches(merged, [merged.pitch, ...(t.chord ?? [])]) : merged;   // 拖旋律音越过叠音里的音：重新排高低
  return next(st, nt);
}
/** 换掉一个音的全部音高（拖和弦里某一个符头 = 只换那一个，别的不动；按高低重排、去重同 withPitches；v0.17.48）。 */
export function setPitches(st: EditorState, i: number, ps: Pitch[]): EditorState {
  const t = tr(st)[i];
  if (!t || t.kind !== "note" || !ps.length) return st;
  const nt = tr(st).slice(); nt[i] = withPitches(t, ps);
  return next(st, nt);
}
export function setDur(st: EditorState, i: number, dur: number): EditorState {
  const t = tr(st)[i];
  if (!t || !isTimed(t) || !validDur(dur)) return st;
  const nt = tr(st).slice(); nt[i] = { ...t, dur };
  return next(st, nt);
}
/** 改歌名（空 = 不填）。 */
/** 两个写法一样不一样（按值比；setPaper / setDensity 判「已经是这样」用，不判断哪个是默认）。 */
const sameAs = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** 换纸（整首歌一个；17-1）：选了 = 写具体的那一种（选的正好是跟着软件时用的那一张也一样写，「跟着软件」走 src/look withLook）。
 *  **换纸只换纸**：舒适 / 紧凑和谱高原样带着走（统筹 2026-11-12 裁定，施工单 7-C）；边距跟着纸（别家的谱带来的边距换了纸就不算数了 = 回到 "default"）。 */
export function setPaper(st: EditorState, kind: PaperKind): EditorState {
  const song: Song = { ...st.song, paper: { kind }, marginMm: "default" };
  return sameAs(song.paper, st.song.paper) && sameAs(song.marginMm, st.song.marginMm) ? st : { ...st, song };   // 已经是这样 = 原样（不多记一步撤销）
}
/** 舒适 / 紧凑（整首歌一个；17-1）：选了 = 写具体的那一档；谱高回到跟着这一档（别家的谱带来的谱高不再算数）。纸和边距不动。 */
export function setDensity(st: EditorState, d: Density): EditorState {
  const song: Song = { ...st.song, density: d, staffMm: "default" };
  return sameAs(song.density, st.song.density) && sameAs(song.staffMm, st.song.staffMm) ? st : { ...st, song };
}
/** 改作者栏（每行去掉行尾空白、去掉头尾空行；全空 = 不填）。 */
export function setCredits(st: EditorState, text: string): EditorState {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+$/, ""));
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const t = lines.join("\n");
  if ((st.song.credits ?? "") === t) return st;
  const song = { ...st.song };
  if (t) song.credits = t; else delete song.credits;
  return { ...st, song };
}
/** 这首歌自己的许可（空 = 不声明）。 */
export function setRights(st: EditorState, text: string): EditorState {
  const t = text.replace(/\r/g, "").trim();
  if ((st.song.rights ?? "") === t) return st;
  const song = { ...st.song };
  if (t) song.rights = t; else delete song.rights;
  return { ...st, song };
}
/** 编排那一行（空 = 不写 = 每张纸按顺序各放一遍；src/score/arrange.ts）。 */
export function setArrangement(st: EditorState, text: string): EditorState {
  const t = text.trim();
  return st.song.arrangement === t ? st : { ...st, song: { ...st.song, arrangement: t } };   // 空 = 明写 ""（16-4 A3）
}
export function setTitle(st: EditorState, title: string): EditorState {
  const t = title.trim(), song = { ...st.song };
  if (t) song.title = t; else delete song.title;
  return (st.song.title ?? "") === t ? st : { ...st, song };
}

// ── 纸 / 声部（0.5.0）────────────────────────────────────────────────────

/** 一张纸的速度看谁：这张纸上在场的、全曲顺序里最上面那位（速度记号只写在它那一行）。 */
export function tempoOwner(song: Song, paper: PaperSeg): string | null { return song.parts.find((p) => paper.tracks[p.id])?.id ?? null; }
/** 一张纸开头的速度（看 tempoOwner 那一行的谱头）；纸上没人 = null。 */
export function sheetStartBpm(song: Song, paper: PaperSeg): number | null {
  const o = tempoOwner(song, paper); if (!o) return null;
  const t = paper.tracks[o].slice(0, headLen(paper.tracks[o])).find((x) => x.kind === "tempo") as Extract<Token, { kind: "tempo" }> | undefined;
  return t ? t.bpm : null;
}
/** 一张纸结尾生效的速度（tempoOwner 那一行走到底）。 */
export function sheetEndBpm(song: Song, paper: PaperSeg): number | null { const o = tempoOwner(song, paper); return o ? tempoAt(paper.tracks[o], paper.tracks[o].length) : null; }
/** 这张纸上每一行谱头的速度都写成 bpm（谱头的速度是这张纸的、不是哪一行的；只有 tempoOwner 那一行算数，其余跟着写齐，免得换了谁在最上面速度就变）。 */
function withSheetBpm(paper: PaperSeg, bpm: number): PaperSeg {
  let changed = false;
  const tracks: Record<string, Token[]> = {};
  for (const [k, toks] of Object.entries(paper.tracks)) {   // 已经对的那一行原样留着（同一个数组：结构共享，undo 快照不多占）
    const h = headLen(toks), i = toks.findIndex((t, j) => j < h && t.kind === "tempo" && t.bpm !== bpm);
    if (i < 0) { tracks[k] = toks; continue; }
    changed = true; tracks[k] = toks.map((t, j) => (j < h && t.kind === "tempo" && t.bpm !== bpm ? { ...t, bpm } : t));
  }
  return changed ? { ...paper, tracks } : paper;
}
/** 换了一张纸上有谁 / 谁在最上面（去掉一行、换绑、挪顺序、加一行）之后：每张纸开头的速度保持改之前的样子（2026-10-08 Opus 5.5；
 *  user「第四章sheet只有第二个声部的时候速度记号失踪了而且好像速度不对」——原来速度只看最上面那一行，别的行谱头是没人看见的旧数，最上面那位一走就跳成旧数）。 */
function keepSheetTempos(before: Song, after: Song): Song {
  return { ...after, papers: after.papers.map((p) => { const b = before.papers.find((x) => x.id === p.id), bpm = b ? sheetStartBpm(before, b) : null; return bpm === null ? p : withSheetBpm(p, bpm); }) };
}
const nextKey = (ids: string[], prefix: string) => `${prefix}${Math.max(0, ...ids.map((x) => Number(new RegExp(`^${prefix}(\\d+)$`).exec(x)?.[1] ?? 0))) + 1}`;
/** 一条 track 末尾生效的调号 / 拍号 / 速度（新纸 / 新声部的谱头照抄它）。 */
const endMarks = (toks: Token[]) => ({ fifths: keyAt(toks, toks.length), minor: keyMinorAt(toks, toks.length), ...timeAt(toks, toks.length), bpm: tempoAt(toks, toks.length) });
/** 加一个声部 = 加一位歌手（**声部就是歌手**：一个声部绑一个角色、一个麦克风，跨纸按它连起来；2026-10-08 user「嗯声部就是歌手」）。
 *  只在 onPaper 这张纸上给它一条只有谱头的 track（谱头抄那张纸第一个在场声部的开头；user「新歌手只出现在当前这张纸嗯」——此前是每张纸都给）；
 *  onPaper = null = 哪张纸都还没有它（「交给新歌手」：接着 rebindTrack 把一条交给它）。在全曲的顺序里排最后。光标跳到它那条（有的话）。
 *  role / mic 的 id 由调用方（休息室 / 录音房）配好。 */
/** after = 插在哪位歌手后面（默认 = 光标所在的那位；找不到 = 加在最后）：user 2026-10-10「加歌手的时候应该是insert next而不是append last」。 */
export function addPart(st: EditorState, part: PartDef, onPaper: string | null = st.at.paper, after: string | null = st.at.part): EditorState {
  if (st.song.parts.some((p) => p.id === part.id)) return st;
  let id = st.nextId;
  const papers = st.song.papers.map((p) => {
    if (p.id !== onPaper) return p;
    const src = st.song.parts.map((x) => p.tracks[x.id]).find((x) => x) ?? [];
    const h = src.slice(0, headLen(src));
    const toks = h.length ? h.map((t) => ({ ...t, id: id++ })) : headTokens({}, (id += 3) - 3);
    return { ...p, tracks: { ...p.tracks, [part.id]: toks } };
  });
  const k = after === null ? -1 : st.song.parts.findIndex((p) => p.id === after);
  const parts = k < 0 ? [...st.song.parts, part] : [...st.song.parts.slice(0, k + 1), part, ...st.song.parts.slice(k + 1)];
  const song = { ...st.song, parts, papers };
  return onPaper && papers.some((p) => p.id === onPaper) ? setFocus({ ...st, song, nextId: id }, onPaper, part.id) : { ...st, song, nextId: id };
}
/** 换绑：这张纸上 from 那一行交给 to 这位歌手（音、歌词、记号原样，只换主人；只改这一张纸。user 2026-10-08「已有的track绑换不同的声部」）。
 *  to 在这张纸上已经有一行 = 两行对调主人（一张纸上一位歌手最多一行；什么都不丢）。光标跟着那一行走（同一个位置）。 */
export function rebindTrack(st: EditorState, paperId: string, from: string, to: string): EditorState {
  const p = st.song.papers.find((x) => x.id === paperId);
  if (!p || from === to || !p.tracks[from] || !st.song.parts.some((x) => x.id === to)) return st;
  const tracks = { ...p.tracks }, mine = tracks[from], theirs = tracks[to];
  if (theirs) { tracks[from] = theirs; tracks[to] = mine; } else { delete tracks[from]; tracks[to] = mine; }
  const lk = { ...(p.looks ?? {}) }, lf = lk[from], lt = lk[to]; delete lk[from]; delete lk[to]; if (lf) lk[to] = lf; if (lt && theirs) lk[from] = lt;   // 这一行怎么画跟着这一行走（v0.16.88）
  const song = keepSheetTempos(st.song, { ...st.song, papers: st.song.papers.map((x) => (x.id === paperId ? withLooks({ ...x, tracks }, lk) : x)) });
  const followMe = st.at.paper === paperId && st.at.part === from;
  return followMe ? setFocus({ ...st, song }, paperId, to, st.caret) : { ...st, song };
}
/** 删一个声部（最后一个不能删）：所有纸上它那条一起没了。 */
export function removePart(st: EditorState, partId: string): EditorState {
  if (st.song.parts.length <= 1 || !st.song.parts.some((p) => p.id === partId)) return st;
  const papers = st.song.papers.map((p) => { const tracks = { ...p.tracks }; delete tracks[partId]; const lk = { ...(p.looks ?? {}) }; delete lk[partId]; return withLooks({ ...p, tracks }, lk); });
  const song = { ...st.song, parts: st.song.parts.filter((p) => p.id !== partId).map((p) => (p.host === partId ? (({ host: _h, ...rest }) => rest)(p) : p)), papers };   // 删了主人 = 房客搬出来自己一行
  const at = st.at.part === partId ? { paper: st.at.paper, part: song.parts[0].id } : st.at;
  return setFocus({ ...st, song }, at.paper, at.part, st.at.part === partId ? undefined : st.caret);
}
/** 声部上下挪一格（谱上从上到下 = Song.parts 的顺序；user 2026-10-08「声部顺序应该能重排」）。每张纸、每条 track 都不动，只换顺序。
 *  速度只看每张纸最上面那一行（tempoOwner）；挪了谁在最上面，每张纸开头的速度照旧（keepSheetTempos 把各行谱头写齐）。 */
/** 每张纸（曲段）开头强制写明力度（v0.10.39；user wishlist「强制要求开头有力度标记」→「每张纸（曲段）开头，对」）：
 *  每位歌手在每张纸上第一个音之前没有力度记号 = 在第一个音前面补一个——**补的是这里本来就生效的那个**（这位在前一张纸（歌里的顺序）最后一个力度；最前面 = mf，同播放的默认），听起来不变。
 *  **补在哪**（第八刀 8-7，统筹 2026-11-12 定）：第一个音前面紧挨着的那一串曲级记号（渐强渐弱、渐到、风格、力度）的最前面——同一个音前面力度在渐强渐弱前面（挪记号那条老规矩）。
 *  v0.10.39 起补在了第一个音紧前面：那一串里本来有渐强渐弱时就成了「渐强渐弱、力度、音」，渐强渐弱和它的终点（补的力度）之间一个音都没有 = 出声上不起作用，谱上发夹从力度字底下起。
 *  返回补了哪几处（纸 / 歌手 / 下标）。纯函数：main 在每次改谱（update，document 的 normalize）时过一遍；**开歌时不补也不理顺**（第 16 条 16-2 / 16-3：开文件时不顺手改；原来开歌时还会把排在渐强渐弱后面的力度挪到前面，那一支删了）——
 *  改谱的时候不动别的记号的先后（光标前放风格记号再开它的小菜单，靠的就是刚放的那个在原处；E2E groove 抓到的）。 */
export function ensureStartDyns(song: Song, nextId: number): { song: Song; nextId: number; added: { paper: string; part: string; index: number }[] } {
  let id = nextId; const added: { paper: string; part: string; index: number }[] = [], last = new Map<string, Dyn>();
  const papers = song.papers.map((pp) => {
    let tracks = pp.tracks, changed = false;
    for (const part of song.parts) {
      let t = tracks[part.id]; if (!t) continue;
      let first = -1, has = false;
      for (let i = headLen(t); i < t.length; i++) { const k = t[i]; if (k.kind === "dyn") { has = true; break; } if (k.kind === "note") { first = i; break; } }
      if (first >= 0) {   // 有力度的那一串 first 是 -1（循环在力度那儿停了）
        let at = first; while (at > headLen(t) && isPhraseMark(t[at - 1])) at--;   // 这一串的最前面（挂在后面那个音上的记号，isPhraseMark）
        tracks = { ...tracks, [part.id]: [...t.slice(0, at), { kind: "dyn", id: id++, value: last.get(part.id) ?? "mf" } as Token, ...t.slice(at)] };
        changed = true; added.push({ paper: pp.id, part: part.id, index: at });
      }
      const tt = tracks[part.id]; for (let i = tt.length - 1; i >= 0; i--) { const k = tt[i]; if (k.kind === "dyn") { last.set(part.id, k.value); break; } }
    }
    return changed ? { ...pp, tracks } : pp;
  });
  return added.length ? { song: { ...song, papers }, nextId: id, added } : { song, nextId, added };
}
/** 一家挨在一起（v0.10.36）：每位主人后面紧跟它的房客（房客之间、各家之间原来的先后不变）。读档 / 挪 / 挂的时候都理一遍——
 *  以前房客没挨着主人时「挪」把它当成单独一块越挪越散，混音台卡片跟着乱序（user「卡片排序在有合租的时候有问题会乱序，可能合租的时候没有正确排好序」）。 */
export function familyOrder(parts: readonly PartDef[]): PartDef[] {
  const ids = new Set(parts.map((p) => p.id)), out: PartDef[] = [];
  for (const p of parts) { if (p.host && ids.has(p.host)) continue; out.push(p); for (const t of parts) if (t.host === p.id) out.push(t); }
  return out.length === parts.length ? out : [...parts];   // 防御：对不上（不该发生）= 原样
}
export function movePart(st: EditorState, partId: string, d: -1 | 1): EditorState {
  const ps = familyOrder(st.song.parts), me = ps.find((p) => p.id === partId); if (!me) return st;
  // 合租（v0.10.24；user「排序同意」）：主人和房客是一家，挪主人 = 整家挪过邻居（邻居也按一家算）；房客只在自家里挪
  if (me.host) {
    const i = ps.indexOf(me), j = i + d, other = ps[j];
    if (!other || other.host !== me.host) return st;
    const parts = ps.slice(); [parts[i], parts[j]] = [parts[j], parts[i]];
    return { ...st, song: { ...st.song, parts } };
  }
  const blocks: PartDef[][] = []; for (const p of ps) { if (p.host && blocks.length && blocks[blocks.length - 1][0].id === p.host) blocks[blocks.length - 1].push(p); else blocks.push([p]); }
  const bi = blocks.findIndex((b) => b[0].id === partId), bj = bi + d;
  if (bi < 0 || bj < 0 || bj >= blocks.length) return st;
  [blocks[bi], blocks[bj]] = [blocks[bj], blocks[bi]];
  return { ...st, song: keepSheetTempos(st.song, { ...st.song, parts: blocks.flat() }) };   // 挪了谁在最上面：每张纸的速度不跟着变
}
/** 合租：partId 挂到 host 的谱线上（host = null = 搬出来自己一行）。主人不能是房客、不能挂自己、有房客的不能再去当房客；挂上 = 排到主人那一家最后（v0.10.24）。 */
export function setPartHost(st: EditorState, partId: string, host: string | null): EditorState {
  const ps = st.song.parts, me = ps.find((p) => p.id === partId); if (!me) return st;
  if (host === null) { if (!me.host && !me.hostBroken) return st; const { host: _h, hostBroken: _b, ...rest } = me; void _h; void _b; return { ...st, song: { ...st.song, parts: ps.map((p) => (p.id === partId ? rest : p)) } }; }   // 断了的合租（hostBroken）选「自己一行」= 去掉
  const h = ps.find((p) => p.id === host);
  if (!h || h.id === partId || h.host || ps.some((p) => p.host === partId)) return st;
  const others = ps.filter((p) => p.id !== partId), hi = others.indexOf(h);
  let at = hi + 1; while (at < others.length && others[at].host === host) at++;
  const { hostBroken: _b, ...me2 } = me; void _b;   // 人重新挂了 = 断了的那一层不要了
  const parts = familyOrder([...others.slice(0, at), { ...me2, host }, ...others.slice(at)]);
  return { ...st, song: keepSheetTempos(st.song, { ...st.song, parts }) };
}
/** 这张纸上加上某个（歌里已有的）声部：一条只有谱头的 track（谱头抄这张纸第一个在场声部的开头）。user 2026-10-08「每个sheet的track数量当然不同」。 */
export function addTrack(st: EditorState, paperId: string, partId: string): EditorState {
  const p = st.song.papers.find((x) => x.id === paperId);
  if (!p || p.tracks[partId] || !st.song.parts.some((x) => x.id === partId)) return st;
  const src = st.song.parts.map((x) => p.tracks[x.id]).find((x) => x) ?? [], h = src.slice(0, headLen(src));
  let id = st.nextId;
  const toks = h.length ? h.map((t) => ({ ...t, id: id++ })) : headTokens({}, (id += 3) - 3);
  // 谱号 / 大谱表 / 自动八度线照这个声部前面最近出现的那一段（没有 = 后面最近的；都没有 = 自动）：吉他一直用低八度的高音谱号不用每段重选（v0.16.88）
  const k = st.song.papers.findIndex((x) => x.id === paperId), others = st.song.papers.filter((x, j) => j !== k && x.tracks[partId]);
  const near = [...others.filter((x) => st.song.papers.indexOf(x) < k)].pop() ?? others.find((x) => st.song.papers.indexOf(x) > k);
  let song = keepSheetTempos(st.song, withTrack(st.song, paperId, partId, toks));
  if (near) { const look = near.looks?.[partId], hc = headClefOf(near.tracks[partId]); song = { ...song, papers: song.papers.map((x) => (x.id !== paperId ? x : withLooks({ ...x, tracks: hc ? { ...x.tracks, [partId]: [...toks, { kind: "clef", id: id++, clef: hc }] } : x.tracks }, look ? { ...(x.looks ?? {}), [partId]: look } : x.looks ?? {}))) }; }
  return setFocus({ ...st, song, nextId: id }, paperId, partId);
}
/** 这张纸上去掉某个声部的那条 track（纸上最后一条不能去）。声部本身还在歌里（别的纸照旧）。 */
export function removeTrack(st: EditorState, paperId: string, partId: string): EditorState {
  const p = st.song.papers.find((x) => x.id === paperId);
  if (!p || !p.tracks[partId] || Object.keys(p.tracks).length <= 1) return st;
  const tracks = { ...p.tracks }; delete tracks[partId];
  const song = keepSheetTempos(st.song, { ...st.song, papers: st.song.papers.map((x) => (x.id === paperId ? { ...x, tracks } : x)) });
  if (st.at.paper !== paperId || st.at.part !== partId) return { ...st, song };
  return setFocus({ ...st, song }, paperId, st.song.parts.find((x) => tracks[x.id])!.id);
}
/** 新的一张纸（接在 after 后面；没给 = 最后；before = 插在 at 前面，v0.16.19 纸 ⋯「在上面插一段」）：每个声部一条只有谱头的 track，谱头照抄上一张纸那个声部结尾时的调号 / 拍号 / 速度
 *  （契约 §6¾：速度每张纸开头明确写一个，新建时照抄上一张纸结尾的；插在第一张前面 = 照抄第一张开头的谱头）。光标跳到新纸上当前声部。 */
export function addPaper(st: EditorState, after?: string, before?: string): EditorState {
  const papers = st.song.papers, b = before ? papers.findIndex((p) => p.id === before) : -1;
  const k = b >= 0 ? b - 1 : after ? papers.findIndex((p) => p.id === after) : papers.length - 1;
  const first = b === 0 ? papers[0] : null;   // 插在最前面：没有上一张，照抄原来第一张开头的谱头
  const prev = first ? null : papers[k] ?? papers[papers.length - 1], id = nextKey(papers.map((p) => p.id), "p");
  let nid = st.nextId;
  const tracks: Record<string, Token[]> = {};
  const bpmEnd = prev ? sheetEndBpm(st.song, prev) : null;   // 速度 = 上一张纸结尾真正生效的（最上面那位那一行），不是各行自己谱头里没人看见的旧数
  for (const part of st.song.parts) {
    if (first) { const t = first.tracks[part.id] ?? st.song.parts.map((x) => first.tracks[x.id]).find((x) => x) ?? []; tracks[part.id] = headTokens(endMarks(t.slice(0, headLen(t))), nid); nid += 3; continue; }
    const own = prev?.tracks[part.id], src = own ?? st.song.parts.map((x) => prev?.tracks[x.id]).find((x) => x) ?? [];
    tracks[part.id] = headTokens({ ...endMarks(src), ...(bpmEnd !== null ? { bpm: bpmEnd } : {}) }, nid); nid += 3;
    // 上一段手选了谱号 = 新段也手选，选上一段结尾时用着的那个（v0.16.88）；自动 / 大谱表照抄（looks 在下面）
    if (own && headClefOf(own)) { let c: ClefName = headClefOf(own)!; for (const t of own) if (t.kind === "clef") c = t.clef; tracks[part.id].push({ kind: "clef", id: nid++, clef: c }); }
  }
  // 曲段名自动起 A B C D（2026-10-08 深夜 Opus 5.5，user「曲段名自动命名ABCD」）：没名字的纸（多半是第一张）先按顺序补上，新纸取下一个没用过的；起过名的不动
  const used = new Set(papers.map((p) => p.name.trim()).filter(Boolean));
  const nextName = () => { for (let r = 1; ; r++) for (let c = 0; c < 26; c++) { const n = String.fromCharCode(65 + c) + (r > 1 ? r : ""); if (!used.has(n)) { used.add(n); return n; } } };
  const named = papers.map((p) => (p.name.trim() ? p : { ...p, name: nextName() }));
  const paper: PaperSeg = withLooks({ id, name: nextName(), tracks }, (first ?? prev)?.looks ?? {});
  const list = named.slice(); list.splice(k + 1, 0, paper);
  return setFocus({ ...st, song: { ...st.song, papers: list }, nextId: nid }, id, st.at.part);
}
/** 复制一张纸（v0.16.61，user 11-09「需要加一个duplicate曲段的功能」）：整张纸（所有声部的轨 + 隐藏与否）照抄一份插在它后面；
 *  每个记号换新编号（同一首歌里不重号；记号之间没有按编号互相引用的）；名字 = name（调用方给，界面字「X 副本」）；光标跳到新纸、同一个声部。 */
export function duplicatePaper(st: EditorState, paperId: string, name: string): EditorState {
  const papers = st.song.papers, k = papers.findIndex((p) => p.id === paperId); if (k < 0) return st;
  const src = papers[k], id = nextKey(papers.map((p) => p.id), "p");
  let nid = st.nextId;
  const tracks: Record<string, Token[]> = {};
  for (const [pid, t] of Object.entries(src.tracks)) tracks[pid] = t.map((x) => ({ ...x, id: nid++ }) as Token);
  const list = papers.slice(); list.splice(k + 1, 0, { ...src, id, name, tracks });
  return setFocus({ ...st, song: { ...st.song, papers: list }, nextId: nid }, id, tracks[st.at.part] ? st.at.part : Object.keys(tracks)[0] ?? st.at.part);
}
/** 删一张纸（最后一张不能删）。 */
export function removePaper(st: EditorState, paperId: string): EditorState {
  const papers = st.song.papers; if (papers.length <= 1) return st;
  const k = papers.findIndex((p) => p.id === paperId); if (k < 0) return st;
  const list = papers.filter((p) => p.id !== paperId), song = { ...st.song, papers: list };
  if (st.at.paper !== paperId) return { ...st, song };
  const to = list[Math.min(k, list.length - 1)];
  return setFocus({ ...st, song }, to.id, st.at.part);
}
/** 纸挪一位（上 / 下）。 */
export function movePaper(st: EditorState, paperId: string, d: -1 | 1): EditorState {
  const list = st.song.papers.slice(), k = list.findIndex((p) => p.id === paperId), j = k + d;
  if (k < 0 || j < 0 || j >= list.length) return st;
  [list[k], list[j]] = [list[j], list[k]];
  return { ...st, song: { ...st.song, papers: list } };
}
/** 小节号印不印（v0.9.42；默认每行开头印）。 */
export function setBarNumbers(st: EditorState, on: boolean): EditorState {
  const v = on ? "line" : "off"; if (st.song.barNumbers === v) return st;
  return { ...st, song: { ...st.song, barNumbers: v } };   // 两档都明写（16-4 A3）
}
/** 歌词怎么排（v0.9.40）：按节奏（默认）/ 按歌词。 */
export function setLyricFit(st: EditorState, v: "lyrics" | "rhythm"): EditorState {
  if (st.song.lyricFit === v) return st;
  return { ...st, song: { ...st.song, lyricFit: v } };
}
/** 谱号记号插在光标处（有选区 = 选区开头）；光标前紧挨着就是一个谱号记号 = 改它（v0.9.28）。 */
export function insertClef(st: EditorState, clef: ClefName): EditorState {
  const toks = tr(st), at = st.sel ? st.sel.from : st.caret, h = headLen(toks), prev = toks[at - 1];
  if (at - 1 >= h && prev?.kind === "clef") { if (prev.clef === clef) return st; const nt = toks.slice(); nt[at - 1] = { ...prev, clef }; return next(st, nt, { sel: null }); }
  const id = st.nextId, nt = toks.slice(); nt.splice(Math.max(h, at), 0, { kind: "clef", id, clef });
  return next(st, nt, { caret: Math.max(h, at) + 1, sel: null, nextId: id + 1, log: [] });
}
/** 八度线插在光标处（有选区 = 选区开头起、选区尾结束）；光标前紧挨着就是一个八度线记号 = 改它（v0.9.28）。 */
export function insertOttava(st: EditorState, shift: -1 | 0 | 1 | 2): EditorState {
  const toks = tr(st), h = headLen(toks);
  if (st.sel && shift !== 0) {   // 选了一段 = 这一段画八度线（开头一个、结尾一个「结束」）
    let id = st.nextId; const nt = toks.slice(), a = Math.max(h, st.sel.from), b = st.sel.to;
    nt.splice(b, 0, { kind: "ottava", id: id++, shift: 0 }); nt.splice(a, 0, { kind: "ottava", id: id++, shift });
    return next(st, nt, { sel: null, caret: b + 2, nextId: id, log: [] });
  }
  const at = st.sel ? st.sel.from : st.caret, prev = toks[at - 1];
  if (at - 1 >= h && prev?.kind === "ottava") { if (prev.shift === shift) return st; const nt = toks.slice(); nt[at - 1] = { ...prev, shift }; return next(st, nt, { sel: null }); }
  const id = st.nextId, nt = toks.slice(); nt.splice(Math.max(h, at), 0, { kind: "ottava", id, shift });
  return next(st, nt, { caret: Math.max(h, at) + 1, sel: null, nextId: id + 1, log: [] });
}
/** 改 / 删某张纸某个声部第 i 个 token（谱号记号 / 八度线记号；null = 删）。光标所在 track 的光标跟着挪。 */
export function setDisplayMark(st: EditorState, paperId: string, partId: string, i: number, value: ClefName | -1 | 0 | 1 | 2 | null): EditorState {
  const paper = st.song.papers.find((p) => p.id === paperId), toks = paper?.tracks[partId], t = toks?.[i];
  if (!toks || !t || (t.kind !== "clef" && t.kind !== "ottava")) return st;
  const nt = toks.slice();
  if (value === null) nt.splice(i, 1);
  else if (t.kind === "clef" && typeof value === "string") { if (t.clef === value) return st; nt[i] = { ...t, clef: value }; }
  else if (t.kind === "ottava" && typeof value === "number") { if (t.shift === value) return st; nt[i] = { ...t, shift: value }; }
  else return st;
  const here = st.at.paper === paperId && st.at.part === partId;
  return { ...st, song: withTrack(st.song, paperId, partId, nt), ...(here && value === null && st.caret > i ? { caret: st.caret - 1 } : {}) };
}
/** 大谱表：每个 token 落在上（1）还是下（2）谱表——按音高自动（中央 C 以下 = 下），手动指定的优先；休止 / 记号跟前一个音。单谱表 = 全 1。 */
export function autoStaffs(tokens: Token[], staves: 1 | 2): Staff[] {
  let last: Staff = 1;
  return tokens.map((t, i) => {
    if (staves !== 2) return 1;
    if (t.kind === "note") last = midiOf(effectivePitch(tokens, i)) < SPLIT_MIDI ? 2 : 1;
    return last;
  });
}
export function staffOfTokens(tokens: Token[], staves: 1 | 2): Staff[] {
  const auto = autoStaffs(tokens, staves);
  let last: Staff = 1;
  return tokens.map((t, i) => {
    if (staves !== 2) return 1;
    const s = (t.kind === "note" || t.kind === "rest") && t.staff ? t.staff : t.kind === "note" ? auto[i] : last;
    last = s; return s;
  });
}
/** 「换谱表」：选中的音 / 刚写的音挪到另一张谱表（手动指定）；已经手动指定的 = 取消指定（回到按音高自动）。 */
export function toggleStaff(st: EditorState, staves: 1 | 2): EditorState {
  if (staves !== 2) return st;
  const toks = tr(st), targets: number[] = [];
  if (st.sel) { for (let i = st.sel.from; i < st.sel.to; i++) if (isTimed(toks[i])) targets.push(i); }
  else { const i = currentIndex(st); if (i >= 0) targets.push(i); }
  if (!targets.length) return st;
  const auto = autoStaffs(toks, 2), nt = toks.slice();
  for (const i of targets) {
    const t = nt[i] as Timed;
    if (t.staff) { const c = { ...t }; delete c.staff; nt[i] = c; }
    else nt[i] = { ...t, staff: auto[i] === 1 ? 2 : 1 };
  }
  // 手分的上下行只有手选的大谱表存得下（v0.16.88）：自动变出来的大谱表上挪了 = 这一段定成大谱表
  const n2 = next(st, nt);
  return setPaperLook(n2, st.at.paper, st.at.part, { grand: true });
}
/** 改曲段名（纸顶那一条；空 = 不填）。 */
export function setPaperName(st: EditorState, paperId: string, name: string): EditorState {
  const t = name.trim(), p = st.song.papers.find((x) => x.id === paperId);
  if (!p || p.name === t) return st;
  return { ...st, song: { ...st.song, papers: st.song.papers.map((x) => (x.id === paperId ? { ...x, name: t } : x)) } };
}

// ── 时间轴（播放、画谱、小节对账都用） ─────────────────────────────────

export interface TimedAt {
  index: number; tok: Timed;
  start: number;            // tick，从头算
  inBar: number;            // tick，从上一条小节线算
  bpm: number;              // 这里生效的速度
  t0: number; t1: number;   // 秒（按速度记号一段一段算；摇摆的音已经扭过）
  /** 摇摆（v0.9.36）：起 / 止被扭了多少（tick；正 = 往后）。没摇 = 没有这两个字段（旧歌逐样本不变）。月读的唱谱按它换算长度（lab-score.ts）。 */
  dw0?: number; dw1?: number;
}

/** 速度表：tick → 从这里起的 bpm（第一个声部压平后的速度记号；其余声部按它算秒数，自己串里的速度记号不算数）。
 *  swing / origin（v0.9.36，摇摆；groove.ts timeMapOf 加）：从这里起一拍里前一个八分占多少（0 = 直），拍的网格从 origin 起数（弱起已经对齐到小节线）。 */
export type TempoMap = { tick: number; bpm: number; swing?: number; origin?: number }[];
/** 摇摆的时间扭曲（v0.9.36；user 2026-10-10「全量摇摆同意，放在一号轨？」）：一拍（四分音符）里前一个八分占 r（0.5 = 直、≈0.667 = 三连音感），拍头拍尾不动；
 *  拍内分段线性（前半拍拉到 r、后半拍压到 1 − r），十六分跟着一起扭。返回 tick 位置 T 被挪了多少（tick）。三种演奏者（乐器 / 元音版 / 月读）都走这一个。 */
export function swingDelta(T: number, origin: number, r: number): number {
  const u = (((T - origin) % TPQ) + TPQ) % TPQ, h = TPQ / 2;
  return (u <= h ? u * 2 * r : r * TPQ + (u - h) * 2 * (1 - r)) - u;
}
/** 这个时值摇不摇：写成连音的（时值不在 64 分音符的网格上：三连音 / 五连音…）不摇（user 同意的设计：已经写成三连音的不再摇）。 */
const SWING_GRID = TPQ / 16;
export function timeline(tokens: Token[], tempoMap?: TempoMap): TimedAt[] {
  const out: TimedAt[] = [];
  let t = 0, bar = 0, sec = 0, bpm = DEFAULT_BPM, k = 0, sw = 0, org = 0, bt = DEFAULT_TIME.beatType;
  tokens.forEach((tok, index) => {
    if (tok.kind === "bar") { bar = t; return; }
    if (tok.kind === "tempo") { if (!tempoMap) bpm = tok.bpm; return; }
    if (tok.kind === "time") { bt = tok.beatType; return; }
    if (!isTimed(tok)) return;
    if (tempoMap) { while (k < tempoMap.length && tempoMap[k].tick <= t) { const e = tempoMap[k]; bpm = e.bpm; if (e.swing !== undefined) { sw = e.swing; org = e.origin ?? 0; } k++; } }
    const len = (tok.dur / TPQ) * (60 / bpm);
    // 摇摆：只在拍子是四分 / 二分（6/8 这类复合拍本来就是三连音的感觉，不摇）、时值在网格上的音
    const swOn = sw !== 0 && (bt === 4 || bt === 2) && tok.dur % SWING_GRID === 0;
    const d0 = swOn ? swingDelta(t, org, sw) : 0, d1 = swOn ? swingDelta(t + tok.dur, org, sw) : 0;
    if (d0 || d1) { const spt = 60 / (bpm * TPQ); out.push({ index, tok, start: t, inBar: t - bar, bpm, t0: sec + d0 * spt, t1: sec + len + d1 * spt, dw0: d0, dw1: d1 }); }
    else out.push({ index, tok, start: t, inBar: t - bar, bpm, t0: sec, t1: sec + len });
    t += tok.dur; sec += len;
  });
  return out;
}
/** 一条 track 的总长（tick）。 */
export const trackTicks = (tokens: Token[]): number => tokens.reduce((a, t) => a + (isTimed(t) ? t.dur : 0), 0);
/** 一张纸的长度 = 上面最长的那条 track（纸界 = 硬对齐点，短的补到这么长）。 */
export const paperTicks = (p: PaperSeg): number => Math.max(0, ...Object.values(p.tracks).map(trackTicks));
/** 一个声部压平成一串（播放 / 派生的 score.musicxml 用）：各纸按序接起来，后面纸的谱头记号变成中途的记号；
 *  某张纸没这个声部 = 只有谱头（抄这张纸第一个在场声部的）+ 整纸休止；短的补休止到纸的长度。starts = 每张纸在这串里从哪个下标起。 */
/** opts.order = 编排展开后的放的顺序（纸 id，可以重复；src/score/arrange.ts）：照它接；没给 = 每张不隐藏的纸按顺序各一遍。
 *  同一张纸第二次起：音 / 记号抄一份、换负 id（压平件里 id 不重复；不落地）。 */
export function flattenPart(song: Song, partId: string, opts: { tempo?: boolean; order?: readonly string[] } = {}): { tokens: Token[]; starts: { index: number; paper: PaperSeg }[] } {
  const out: Token[] = [], starts: { index: number; paper: PaperSeg }[] = [];
  let id = -1;   // 补的休止 / 抄的记号用负 id（不落地，只在这一串里；文件里的 id 由写的那边编）
  let k = -1;
  const seq = opts.order ? opts.order.flatMap((pid) => song.papers.filter((p) => p.id === pid)) : song.papers.filter((p) => !p.hidden);   // 编排里点名的照放（隐藏的也放）
  const seen = new Set<string>();
  seq.forEach((p00) => {
    const again = seen.has(p00.id); seen.add(p00.id);
    const p0 = expandPaper(song, p00, () => id--);   // 谱内反复 / 跳转：这张纸先按它的结构展开成直线（src/score/repeats.ts；2026-10-09）
    const p: PaperSeg = again ? { ...p0, tracks: Object.fromEntries(Object.entries(p0.tracks).map(([k2, t]) => [k2, t.map((x) => ({ ...x, id: id-- }))])) } : p0;
    k++;
    const have = p.tracks[partId], len = paperTicks(p);
    starts.push({ index: out.length, paper: p });
    let toks: Token[];
    if (have) toks = have;
    else {
      const src = song.parts.map((x) => p.tracks[x.id]).find((x) => x) ?? [];
      toks = src.slice(0, headLen(src)).map((t) => ({ ...t, id: id-- }));
      // tempo：这张纸上没这位歌手，但要它带着速度（速度表 / 压平件的第一个声部）——照这张纸最上面那位在场歌手的中途速度记号，补的休止在那几处断开
      //   （2026-10-08 Opus 5.5：新歌手只出现在当前纸以后，最上面那位常常不在某张纸上，原来只抄谱头会丢掉那张纸中途的变速）
      if (opts.tempo) {
        let t = 0, at = 0;
        for (const u of src.slice(headLen(src))) {
          if (u.kind === "tempo") { if (t > at) toks.push({ kind: "rest", id: id--, dur: t - at }); toks.push({ ...u, id: id-- }); at = t; }
          else if (isTimed(u)) t += u.dur;
        }
        if (at > 0 && len > at) { toks.push({ kind: "rest", id: id--, dur: len - at }); }
      }
    }
    if (k === 0) out.push(...toks);
    else { const h = headLen(toks); out.push(...toks.slice(0, h).map((t) => ({ ...t, id: id-- })), ...toks.slice(h)); }   // 后面纸的谱头：抄一份当中途记号（id 不撞）
    const pad = len - trackTicks(toks);
    if (pad > 0) out.push({ kind: "rest", id: id--, dur: pad });
  });
  return { tokens: out, starts };
}
/** 第一个声部的速度表（压平后的速度记号按 tick 列出来；别的声部按它算秒数）。 */
export function tempoMapOf(song: Song, order?: readonly string[]): TempoMap {
  const first = song.parts[0]; if (!first) return [];
  const { tokens } = flattenPart(song, first.id, { tempo: true, ...(order ? { order } : {}) }), map: TempoMap = [];
  let t = 0;
  for (const tok of tokens) { if (tok.kind === "tempo") map.push({ tick: t, bpm: tok.bpm }); else if (isTimed(tok)) t += tok.dur; }
  return map;
}

/** 每个小节（两条小节线之间）实际拍数和那里的拍号是否对得上——只用来轻标，不拦（家规：不许规训）。 */
export function barFill(tokens: Token[]): { from: number; to: number; ticks: number; full: boolean }[] {
  const wantOf = (b: number, bt: number) => (b * WHOLE) / bt;
  let want = wantOf(DEFAULT_TIME.beats, DEFAULT_TIME.beatType);
  const out: { from: number; to: number; ticks: number; full: boolean }[] = [];
  let from = 0, ticks = 0;
  tokens.forEach((tok, i) => {
    if (tok.kind === "bar") { out.push({ from, to: i, ticks, full: ticks === want }); from = i + 1; ticks = 0; }
    else if (tok.kind === "time") want = wantOf(tok.beats, tok.beatType);
    else if (isTimed(tok)) ticks += tok.dur;
  });
  return out;
}
