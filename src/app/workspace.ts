import { _t } from "../i18n/index.ts";
// workspace.ts —— 编辑模式 + 底座（pad 那个位子放什么）的唯一规则表。created 2026-10-10 by Claude Opus 5.5
// user 2026-10-10：「模式！音，歌词，强度和articulation！我早就想用退格删强度曲线了。还有一个就是播放模式，锁写谱，但是可以调录音室」
//   →「强度和演奏法能不能合并，就是符号编辑，和别的符号也合并」→「录音室的键盘位化，和键盘互相排斥，或者不如说就是键盘的模式和编辑模式好好对齐一下。
//   不过录音室不是键盘。这么说键盘的模式键是不是能摘下来。好好理一下架构，可能得收一下屎山」。
// 根问题（账本「轻点打架」）：一次轻点在同一块地方要服务太多东西（光标 / 歌词框 / 记号菜单 / 拖音…），靠命中区先后顺序分 = 误点。
//   做法 = 模式定「这一下点的是哪一层」：谱面（score-view）、退格、底座都只看这张表，不在各处另写判断。
// 纯数据 + 纯函数（node 测试）；DOM 归 main.ts（applyWorkspace）。

/** 音 = 写音（音 / 休止 / 小节线；pad 音键）；词 = 写歌词；符 = 一切不占时值的记号（力度 / 渐强渐弱 / 演奏法 / 调号拍号速度 / 反复 / 风格 / 句号；pad 符号格）；听 = 锁住谱只听。 */
export type Mode = "notes" | "lyrics" | "symbols" | "listen";
export const MODES: readonly Mode[] = ["notes", "lyrics", "symbols", "listen"];
/** 模式条上的钮（v0.10.37）：音 / 词 / 听——「符」不再是一个模式，是「音」里的另一面键盘（小键盘顶上「符 / 音」切；user「音和符应该只是是个模式，你看一下切换放哪里，反正不应该用模式来切」）。 */
export const MODE_BAR: readonly Mode[] = ["notes", "lyrics", "listen"];
/** 模式条上哪个钮亮：用符号格时「音」亮。 */
export const barMode = (m: Mode): Mode => (m === "symbols" ? "notes" : m);
export const MODE_LABEL: Record<Mode, string> = { notes: _t("音"), lyrics: _t("词"), symbols: _t("符"), listen: _t("听") };
/** 模式钮的图标：窄（32 px），放不下英文单词，中英文都用图标（user 2026-11-04「能图标就不文字」）。 */
export const MODE_ICON: Record<Mode, string> = { notes: "music-note", lyrics: "lyrics-bubble", symbols: "music-note", listen: "headphones" };
export const MODE_TITLE: Record<Mode, string> = {
  notes: _t("音：写音和记号——谱上音和记号都能改（点音 = 光标，笔 / 鼠标拖音 = 改音高 / 时值；点记号 = 它的菜单、按住拖 = 挪）；小键盘顶上「符 / 音」切音键 / 符号格，退格删什么跟着键盘"),
  lyrics: _t("词：点音或它下面 = 写这个音的歌词；按住字拖 = 挪 / 合；退格 = 删光标前那个音的字"),
  symbols: _t("符：键盘 = 符号格（力度、渐强渐弱、演奏法、调号 / 拍号 / 速度、反复、风格；退格 = 删记号）。谱上和「音」一样：音和记号都能改"),
  listen: _t("听：谱锁住防误触——轻点只认看谱的（声部名 / 翻纸 / 本段），不跳播；长按 / 右键谱面 = 从这儿放 / 接着放 / 从头放；空格 = 放 / 停；底下是混音台（Esc 回到写）"),
};

/** 一个模式下谱面的每种手势归谁（score-view 只看这个）。 */
export interface ModeRules {
  /** 能改谱（false = 听：轻点只认看谱的、不跳播；长按 / 右键 = 从这儿放的小菜单；拖 = 滚动；别的不接）。 */
  edit: boolean;
  /** 笔 / 鼠标按在音上拖 = 改音高 / 时值。 */
  noteDrag: boolean;
  /** 点音 / 歌词位 = 开歌词框；按住字拖 = 挪 / 合。 */
  lyrics: boolean;
  /** 点力度记号 / 渐强渐弱 / 调号拍号速度 / 反复 / 风格 = 它的菜单或框；按住拖 = 挪。 */
  symbols: boolean;
  /** 退格删什么。 */
  backspace: "notes" | "lyrics" | "symbols" | null;
}
export const RULES: Record<Mode, ModeRules> = {
  // 音 / 符在谱面上一起编辑（v0.10.36；user「音和符应该可以一起编辑，而不是分开来，不知道这样会频繁误触吗，我觉得不大会。然后这里就是键盘还是需要那个切换机制」）：
  //   两个模式谱面上一样（拖音 + 点 / 拖记号都认）；只差底下的键盘（音键 / 符号格）和退格删什么（跟着键盘）
  notes: { edit: true, noteDrag: true, lyrics: false, symbols: true, backspace: "notes" },
  lyrics: { edit: true, noteDrag: false, lyrics: true, symbols: false, backspace: "lyrics" },
  symbols: { edit: true, noteDrag: true, lyrics: false, symbols: true, backspace: "symbols" },
  listen: { edit: false, noteDrag: false, lyrics: false, symbols: false, backspace: null },
};
/** 修改锁锁着时的谱面规则（2026-11-10，Claude Fable 5.2；家族修改锁标准第 ① 道）：能放光标、能选中（复制是逃生口）、能看；
 *  拖音 / 歌词框 / 记号的菜单和挪动 / 退格都不接——手势不许做到一半才在写入口被拒。听模式本来就什么都不接，原样。 */
export const lockedRules = (r: ModeRules): ModeRules => ({ ...r, noteDrag: false, lyrics: false, symbols: false, backspace: null });

/** 底座（pad 那个位子）：音键 / 符号格 / 录音室 / 空（收起）。录音室不是键盘，但占同一个位子、和键盘互斥。 */
export type Dock = "keys" | "symbols" | "studio" | "none";
export interface WorkspaceState {
  mode: Mode;
  /** 键盘收起了：只由手动的钮改（pad 的「收起」、底下的「键盘」、点亮着的模式钮、「弹」、进模式）；点谱 / 点空白不改（v0.16.55，user 11-09
   *  「选中音符的时候不应该自动弹键盘，键盘是不是应该只手动toggle比较好？」「鼠标点空白不应该出键盘，不然电脑上很难受」）。 */
  collapsed: boolean;
  /** 打字中（歌词 / 歌名 / 作者栏的框开着，系统键盘要上来）：键盘暂时让开，不动 collapsed；点回谱上 = 回到手动设的样子（user 早先「键盘输入歌词的时候音乐键盘应该hide」）。 */
  aside?: boolean;
  /** 试音中（乐器目录 / 乐器页开着：底座放音键，只弹不写）。 */
  tryout: boolean;
}
/** 底座放什么：收起 > 试音 > 按模式（试音时打字让开不算，收起算）——每个模式自己的键盘（v0.10.2；user「能不能混音台就是听的键盘，不用单独一个键，就是不同功能有不同键盘。歌词的时候是ipad键盘」）：
 *  音 = 音键、符 = 符号格、听 = 混音台、词 = 空（用系统键盘）。 */
export function dockOf(s: WorkspaceState): Dock {
  if (s.tryout) return s.collapsed ? "none" : "keys";   // 试音时键盘也能收起（顶条「键盘」/ 底下的键盘钮弹回来；v0.18.3，user 11-30「选乐器的时候键盘可以隐藏（但是也有键可以弹回来）」）
  if (s.collapsed || s.aside) return "none";
  return s.mode === "notes" ? "keys" : s.mode === "symbols" ? "symbols" : s.mode === "listen" ? "studio" : "none";
}
/** 这个模式底下有东西可收起 / 弹出吗（底下那粒 tab 露不露；听 = 混音台）。 */
export const hasKeys = (m: Mode): boolean => m === "notes" || m === "symbols" || m === "listen";

/** 底座（键盘 / 混音台）贴右边一栏的判断。默认贴底（user 2026-10-21「ui默认键盘在下面，就是很长很宽的屏幕，键盘，混音台，都在下面」）；
 *  同日下午 user「实在做不到再贴右边。比如只能看到一行谱子」→ 取代上午那版的固定阈值「横屏且 ≤ 720 高放左边」：
 *  贴底之后谱面剩下的高看不到 SIDE_DOCK_LINES 行谱（一行谱 ≈ LINE_SP 个线间距：五线 4 + 上下留白 + 歌词，单声部）= 只剩约一行 → 底座改贴**右边**；
 *  屏幕不够宽放右边一栏（竖屏 / 手机竖着）= 照旧贴底。底座的高按键盘贴底时量（混音台跟键盘同一个判断，切模式底座不跳）；
 *  一格几 px 按贴底时谱面的自动大小算（和用户的缩放无关）——所以只跟设备（屏幕大小 + 键盘排数）走，不跟歌走。
 *  styles.css 那一档的规则全挂在 #stage[data-side="right"] 上（main.ts syncDock 写；test/dock-layout.test.ts 守着 CSS 里不再有按长宽比 / 高度分的底座 @media）。added 2026-10-21 by Claude Fable 5.1 */
export const SIDE_DOCK_W = 340, SIDE_DOCK_LINES = 2, LINE_SP = 14, SIDE_DOCK_MIN_SCORE_W = 360;
export function sideDock(stageW: number, stageH: number, dockH: number, spPx: number): boolean {
  if (stageW - SIDE_DOCK_W < SIDE_DOCK_MIN_SCORE_W) return false;
  return stageH - dockH < SIDE_DOCK_LINES * LINE_SP * spPx;
}
/** 键盘浮起来（钉在谱那一块的右下角）的判断（v0.17.52，键盘设计稿 ai-docs/20261113-keyboard-round-design.md 第四节；user 2026-11-12「超级大屏的时候medo真的很难看，能不能变成一个类似右下角浮窗的东西」、
 *  11-13 深夜「写死在右下角，不做成能拖的 可以」）：pref = 键盘「布局…」里的「位置」（这台设备）——自动 = 谱那一块宽过 FLOAT_MIN_W 才浮（最大的 iPad 横过来 1376，永远不自己浮）；
 *  贴底 = 不浮（照旧贴底，贴底后只剩约一行时照旧贴右边）；右下角 = 一直浮。浮不浮只管键盘那两面（音键 / 符号格）：混音台要宽、照旧贴底，CSS 只在 data-dock = keys / symbols 时按浮着摆。 */
export type DockPlace = "bottom" | "right" | "float";
export type PadPlace = "auto" | "bottom" | "corner";
export const FLOAT_MIN_W = 1600, FLOAT_W = 560;
export function dockPlace(stageW: number, stageH: number, dockH: number, spPx: number, pref: PadPlace): DockPlace {
  if (pref === "corner" || (pref === "auto" && stageW > FLOAT_MIN_W)) return "float";
  return sideDock(stageW, stageH, dockH, spPx) ? "right" : "bottom";
}
/** 现在底座在右边一栏吗（main.ts syncDock 算好写在 #stage 的 data-side 上；studio.ts / layoutWidth 读这里，不自己算）。 */
export const sideDocked = (stage: HTMLElement | null | undefined): boolean => stage?.dataset.side === "right";
