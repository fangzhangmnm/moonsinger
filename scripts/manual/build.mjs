// GPT-6（小版本、变体未知）· Codex · 2026-12-29
// Node 24+. Run after composing the site: node scripts/manual/build.mjs prod-tree site
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chapters } from './guide.mjs'
import assert from 'node:assert/strict'

const [source, dest] = process.argv.slice(2)
assert(source && dest && resolve(source) !== resolve(dest), 'Provide release source and separate site directory')
const load = path => import(pathToFileURL(resolve(source, 'src', path)))
const { APP_VERSION } = await load('version.ts')
const { BINDINGS, chordName, renderKeysDoc } = await load('keyboard/keys.ts')
const { S } = await load('i18n/strings.ts')
const read = file => readFileSync(file, 'utf8')
const css = read(new URL('./manual.css', import.meta.url))
const shell = read(join(source, 'index.html'))
const base = 'https://sing.weebpaint.com/'
const en = base+'manual/', zh = en+'zh/'
const locales = {en, 'zh-Hans':zh, 'x-default':en}
const out = (name, data) => writeFileSync(join(dest,name),data)
const esc = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const icon = id => {
  const match = shell.match(new RegExp('<symbol id="'+id+'"[^>]*?(viewBox=[^>]*>[^]*?)</symbol>'))
  assert(match, id)
  return '<svg aria-hidden="true" '+match[1]+'</svg>'
}
const prose = s => esc(s).replace(/\*\*(.*?)\*\*/g,'<strong>$1</strong>')
  .replace(/\[([a-z-]+)\|([^\]]+)\]/g, (_,id,label)=>'<b class="button">'+icon(id)+label+'</b>')
const links = (tag='link') => Object.entries(locales).map(([lang,url]) =>
  '<'+tag+' rel="alternate" hreflang="'+lang+'" href="'+url+'"/>').join('\n')
const rowCount = renderKeysDoc().split('\n').filter(line=>line.startsWith('| '+String.fromCharCode(96))).length
function shortcuts(isZh) {
  const tr = text => {
    if (isZh || !/[\u3400-\u9fff]/u.test(text)) return esc(text)
    if (/^小键盘 [0-9]$/.test(text)) return "Numpad "+text.at(-1)
    const translated = S[text]?.en
    assert(translated, 'Missing English keyboard label '+text)
    return esc(translated)
  }
  const groups = new Map()
  function add(group, keys, cells) {
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push([keys,...cells])
  }
  const keys = b => b.show ? tr(b.show) : b.keys.map(k=>tr(chordName(k))).join(' / ')
  for (const b of BINDINGS) {
    const {write,edit,impro} = b.does
    if (write || edit || impro) add(b.group,keys(b),[tr(write||'—'), tr(edit||'—'), impro?tr(impro):isZh?'照常':'As usual'])
  }
  for (const [mode,group] of Object.entries({lyric:'歌词框',mark:'记号框',sheet:'面板（导出好了）'}))
    for (const b of BINDINGS) if (b.does[mode]) add(group,keys(b),[tr(b.does[mode])])
  assert.equal([...groups.values()].flat().length,rowCount)
  return [...groups].map(([name,rows],i)=>{
    const labels = rows[0].length === 4 ? (isZh?['按键','写','改','弹']:['Key','Write','Edit','Jam'])
      : (isZh?['按键','操作']:['Key','Action'])
    return `<h3 id="keys-${i+1}"><a href="#keys-${i+1}">${tr(name)}</a></h3>
    <table><thead><tr>${labels.map(l=>'<th scope="col">'+l+'</th>').join('')}</tr></thead>
    <tbody>${rows.map(([k,...actions])=>`<tr><th scope="row"><kbd>${k}</kbd></th>${actions.map((a,n)=>`<td data-label="${labels[n+1]}">${a}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  }).join('\n')
}
function page(c) {
  const t=(a,b)=>c?b:a
  const url=t(en,zh), lang=t('en','zh-Hans')
  const title=t('MoonSinger User Guide – Music Notation, Vocal Synthesis and Composition','MoonSinger 使用手册｜写歌、简谱、五线谱与歌声合成')
  const desc=t('Play a melody, write it down, add lyrics and let Tsukuyomi-chan sing. Learn to arrange parts, mix, save MusicXML projects and export MP3 and PDF.',
    '先弹一句，再写成简谱或五线谱，填上歌词让小月相唱出来。学习添加声部、混音、保存 MusicXML 工程、导出 MP3 和 PDF，查阅完整快捷键。')
  const keysTitle=t('Keyboard shortcuts','键盘快捷键')
  const list=[...chapters,['keys',keysTitle,keysTitle]]
  const img=base+'og-card-1200x630.jpg'
  const alt=t('MoonSinger on iPad beside Tsukuyomi-chan holding a moon','iPad 上的 MoonSinger 和捧着月亮的小月相')
  const meta={'og:type':'article','og:site_name':'MoonSinger','og:locale':t('en_US','zh_CN'),'og:locale:alternate':t('zh_CN','en_US'),
    'og:title':title,'og:description':desc,'og:url':url,'og:image':img,'og:image:width':'1200','og:image:height':'630','og:image:alt':alt,
    'twitter:card':'summary_large_image','twitter:title':title,'twitter:description':desc,'twitter:image':img,'twitter:image:alt':alt}
  const open=t('Open MoonSinger','打开 MoonSinger')
  return `<!doctype html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${desc}">
<link rel="canonical" href="${url}">${links()}
${Object.entries(meta).map(([k,v])=>`<meta ${k.startsWith('og:')?'property':'name'}="${k}" content="${esc(v)}">`).join('\n')}
<link rel="icon" href="/icon-32.png">
<style>${css}</style></head>
<body id="top"><header><a class="brand" href="/">MoonSinger</a>
<a class="lang" href="${t('/manual/zh/','/manual/')}" lang="${t('zh-Hans','en')}">${t('简体中文','English')}</a>
<a class="launch" href="/">${open} ↗</a></header>
<div class="wrap"><nav aria-label="${t('Contents','目录')}"><small>${t('In this guide','目录')}</small>
${list.map(([id,a,b],i)=>`<a href="#${id}"><i>0${i+1}</i>${t(a,b)}</a>`).join('')}
</nav><main>
<div class="hero"><small>MoonSinger &nbsp; / &nbsp; ${APP_VERSION.split('-')[0]}</small>
<h1>${t('User guide','使用手册')}</h1>
<p>${t('Sing before writing a song.','先唱，再写歌。')}</p></div>
${list.map(([id,a,b,steps],i)=>`<section id="${id}"><h2><a href="#${id}"><i>0${i+1}</i>${t(a,b)}</a></h2>
${steps?steps.map(([e,z])=>'<p>'+prose(t(e,z))+'</p>').join(''):`
<p>${t('Write inserts notes at the cursor. Edit changes a selection. Jam lets you hear the note keys without writing. Other shortcuts still work. Use ⌘ on a Mac in place of Ctrl.',
'「写」在光标处插入，「改」作用于选区。「弹」让音键只响不写，其他快捷键照常有效。Mac 上用 ⌘ 代替 Ctrl。')}</p>
${shortcuts(c)}`}
<a class="back" href="#top">↑ ${t('Back to top','回到顶部')}</a></section>`).join('')}
<footer><a href="/">${open}</a> · <a href="https://github.com/fangzhangmnm/moonsinger">GitHub</a> · <a href="https://fangzhangmnm.itch.io/moonsinger">itch.io</a></footer>
</main></div></body></html>`
}
mkdirSync(join(dest,'manual/zh'),{recursive:true})
out('manual/index.html',page(false))
out('manual/zh/index.html',page(true))
out('robots.txt','User-agent: *\nAllow: /\nSitemap: '+base+'sitemap.xml\n')
out('sitemap.xml',`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
<url><loc>${base}</loc></url>
${[en,zh].map(url=>'<url><loc>'+url+'</loc>'+links('xhtml:link')+'</url>').join('\n')}
</urlset>\n`)
// Only touch the assembled production entry. No changes to the installable app or the download bundles.
const entry = read(join(dest,'index.html'))
const help = '<link rel="help" href="/manual/">'
assert(entry.includes('</head>') && entry.includes('<body>'))
if (!entry.includes(help)) out('index.html',entry.replace('</head>',help+'\n</head>')
  .replace('<body>', '<body><noscript><a href="/manual/">MoonSinger user guide</a> · <a href="/manual/zh/">中文使用手册</a></noscript>'))
console.log(APP_VERSION, rowCount, 'keyboard rows per language')
