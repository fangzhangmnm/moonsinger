// GPT-6（小版本、变体未知）· Codex · 2026-12-29
// Inline [symbol|label] uses the actual button artwork from this release.
export const chapters = [
  ['jam', 'Play before you write', '先弹，不急着写', [
    ['Open a new song. If MoonSinger asks how you read music, pick the notation you like. You can start with the defaults. Tap the score to bring up the keys.',
     '打开一首新歌。第一次打开时，如果看到读谱习惯设置，选你熟悉的谱种就好，也可以沿用默认设置。点一下谱面，叫出键盘。'],
    ['Tap the plug [unplugged|Jam] near the top right of the keyboard. Try a few numbered keys. You’ll hear a voice, and the score will stay blank. On a computer, press the backtick key (**`**) to toggle Jam and use **1–7** to play.',
     '点键盘右上方的插头 [unplugged|弹]，随手按几个数字键。你会听见人声，谱纸上还是空的。用电脑键盘可以按反引号键（**`**）切换「弹」，按 **1–7** 试音。'],
    ['Hum a short phrase. Find its first note on the keys, then try the next one. If you like what you hear, play it once more. Jam doesn’t record your performance.',
     '随口哼一句，在琴键上找到第一个音，再摸索第二个。碰到一句喜欢的，就再弹一遍，记住它。「弹」不会录下刚才的演奏。']
  ]],
  ['write', 'Put a phrase on the score', '把刚才那句写下来', [
    ['Tap [unplugged|Jam] again to turn it off. In [music-note|Notes], tap where you want to start and play the phrase again. Each key adds a note at the cursor. The numbers follow the song’s key.',
     '再点一下 [unplugged|弹]，把它关掉。切到 [music-note|音]，点一下想开始的位置，把刚才那句再弹一遍。这次每按一下就会在光标处写下一个音。数字表示当前调里的音级。'],
    ['Take your time between keys. The duration control sets the length of each note. On a computer, **8** halves the duration and **9** doubles it. Press **0** for a rest. Use **↑** or **↓** to move the note just before the cursor by one step.',
     '按键之间可以慢慢想。每个音有多长，由键盘上的时值控制。电脑上按 **8** 把时值减半，按 **9** 加倍，按 **0** 写休止符。用 **↑** 或 **↓** 将光标前的音升降一级。'],
    ['Tap [play-from-start|Play] or press **Space** to listen. Notes with no words are hummed. To change a pitch, drag a note up or down with the mouse or pen. Tap a gap to go back to inserting notes.',
     '点 [play-from-start|播放] 或按 **空格** 听一遍。还没填词的音，小月相会哼出来。用鼠标或笔上下拖动音符，就能改它的音高。点音符之间的空隙，回到插入状态。']
  ]],
  ['lyrics', 'Give the singer words', '给小月相填词', [
    ['On the Voice part, choose [lyrics-bubble|Lyrics] and tap the first note or just below it. Type one syllable. **Space** moves to the next note. Use **-** between syllables of the same English word.',
     '在「人声」这一行切到 [lyrics-bubble|词]，点第一个音或它正下方。输入一个字，用 **空格** 走到下一个音。中文输入法也可以一次选定一串字，按顺序填到后面的音上。'],
    ['For example, type **sun**, press **-**, then type **light**. Press **Enter** to finish and play it back. Use **Shift+Tab** in the lyrics box to go back one note.',
     '英文单词可以拆开唱。比如输入 **sun**，按 **-** 跳到下一个音，再输入 **light**。按 **回车** 收起输入框，播放听一遍。填词时按 **Shift+Tab** 可以回到上一个音。'],
    ['Tsukuyomi-chan sings English, Chinese and Japanese. Allow time for the first voice download. If tapping an empty lyric slot does nothing, check the performer. Instruments and the vowel-only voice can’t sing words.',
     '小月相能唱中文、日文和英文。第一次唱词要联网加载歌声模型。如果点空白歌词位没反应，看看这一行选的是谁。乐器和只哼唱的元音版都不能唱词。']
  ]],
  ['arrange', 'Add a second part', '给歌声配一件乐器', [
    ['Below the score, choose **＋ Part** and then **＋ New part…**. Pick an instrument, such as a piano. Tap the new row, switch to [music-note|Notes] and add just a few notes. Play from the beginning to hear both parts together.',
     '在谱面下方点 **＋ 声部**，再点 **＋ 新声部…**，挑一件乐器，比如钢琴。点新的一行，切回 [music-note|音]，先写几个音。从头播放，听听两行合在一起的效果。'],
    ['A new part belongs to the current section. For a change of scene, choose **＋ New section**. Add an existing part there to keep its instrument and mixer settings.',
     '新声部只加在当前曲段。想接着写下一段，点 **＋ 新曲段**。在新段里加已有声部，就能沿用它的乐器和混音设置。'],
    ['Prefer numbered notation? In **Page settings**, open **Reading** and change **Notation** to **Numbered (jianpu)**. You can switch back to staff notation without retyping the notes.',
     '习惯看简谱？在 **页面设置** 里打开 **看谱**，把 **谱种** 换成 **简谱**。想看五线谱时切回来就行，不需要重新输入。']
  ]],
  ['save', 'Mix, save and export', '混音、保存与导出', [
    ['Choose [headphones|Listen] to bring up the mixer. Start playback and lower the accompaniment fader until you can hear the words clearly. Mute the accompaniment briefly to compare.',
     '点 [headphones|听] 打开混音台。播放时慢慢拉低伴奏的推子，直到能听清歌词。把伴奏静音一下，再打开，对比听听。'],
    ['To keep editing later, tap the disk icon to **Save** or press **Ctrl / ⌘ + S**. Keep the **.mxl** project. It contains compressed MusicXML and MoonSinger’s own settings. To return to a downloaded project, choose [menu|Menu] → **Open local file…**.',
     '下次还要接着写，点顶栏的软盘图标或按 **Ctrl / ⌘ + S**。保留 **.mxl** 工程，它里面有压缩的 MusicXML 和 MoonSinger 自己的设置。下次从 [menu|菜单] → **打开本机文件…** 就能读回下载的工程。'],
    ['For a recording to share, choose [menu|Menu] → **Export…** and select **MP3**. For musicians who need the printed score, export a **PDF**. Keep the project alongside these copies.',
     '给朋友听，用 [menu|菜单] → **导出…**，选 **MP3**。给乐手打印谱子，导出 **PDF**。导出后记得把工程也留下。']
  ]]
]
