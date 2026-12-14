// 今日词汇 · dsh-go 原生版（MVP）
//
// 复用 dsh-vocab-study 0.3.6 的 core/（半衰期回归、选词排期、三档评分、辨词），
// 只把界面层换成 dsh-go 的原生视图：输入框上方一条状态条 + 两个面板。
//
// 与网页版的差别（刻意的）：
//   · 不画 DOM / 不读 CSS —— 外观交给 App；
//   · 进度落在本机文件里（~/.dsh/dsh-go/data/local-vocab-study/），不写 localStorage；
//   · 只内置四级词库（4,491 词），其余词库如实降级成「本机未内置」。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { createApp } from './vocab/app.mjs'

export const name = 'local-vocab-study'

const RATING = { FORGOT: 'forgot', FUZZY: 'fuzzy', KNOWN: 'known' }

// ── 本机存储：core 要的那个 storage 端口 ──────────────────────
// 契约只有 get / set（append、list 是老的整表记录用的，这里给空实现）。
// 同步写 + 先写临时文件再 rename：进程被结束时不会留下半个 JSON。
function dataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'dsh-go', 'data', name)
}

function createFileStorage() {
  const dir = dataDir()
  const file = join(dir, 'state.json')
  let cache = null
  try {
    cache = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    cache = {}
  }
  if (!cache || typeof cache !== 'object') cache = {}

  const flush = () => {
    try {
      mkdirSync(dir, { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(cache), 'utf8')
      renameSync(tmp, file)
    } catch {
      // 写不进去就只活在内存里：不因为磁盘问题卡住正在答题的人
    }
  }

  return {
    async get(key) {
      return cache[key] ?? null
    },
    async set(key, value) {
      cache[key] = value
      flush()
    },
    append() {},
    list() {
      return []
    },
  }
}

// ── 内核：一个窗口一份，异步初始化一次 ────────────────────────
let appPromise = null

function core() {
  if (!appPromise) {
    appPromise = (async () => {
      const app = createApp({ storage: createFileStorage() })
      await app.init()
      return app
    })()
    appPromise.catch(() => {
      // 初始化失败就让下次重试，不把失败永久记住
      appPromise = null
    })
  }
  return appPromise
}

// ── 数据投影：把内核状态压成视图要读的那几个字段 ──────────────

/** 界面语言。数据函数拿到 caps.locale 时更新它；project 是纯同步的，靠这个开关。 */
let zhUi = true

function project(app) {
  const s = app.state
  const card = s.card
  const reveal = s.lastReveal
  const container = s.container
  const stats = s.stats || {}
  const total = container?.stats?.containerSize || container?.stats?.size || 0
  const done = s.covered || 0
  // lastPlan 不在快照里（只有 lastReveal），计划文案从内核原始状态取。
  const plan = app.raw?.lastPlan || null

  // 音标统一用 /…/ 包起来。词库里两种写法都有：手写词条带 "/əˈbændən/"，
  // 补全词条只有 "daiv"。已经在斜杠或方括号里的原样保留，别叠成 //daiv//。
  const ipaText = (raw) => {
    const t = String(raw || '').trim()
    if (t === '') return ''
    if (/^[/\[]/.test(t)) return t
    return `/${t}/`
  }

  const base = {
    ready: !!s.ready,
    finished: !!s.roundFinished,
    covered: done,
    total,
    percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0,
    streak: s.streak?.current || 0,
    longest: s.streak?.longest || 0,
    levelName: stats.level?.name || '—',
    levelExp: stats.level?.exp ?? 0,
    levelNext: stats.level?.nextAt ?? 0,
    todayAnswered: stats.todayAnswered ?? 0,
    accuracy: stats.todayAccuracy ?? 0,
    headline: container?.explanation?.headline || '',
    offline: !!s.offline,
    readOnly: !!s.readOnly,
    readOnlyReason: s.readOnlyReason || '',
  }

  if (!card) {
    return {
      ...base,
      topLine: [total > 0 ? `${done}/${total}` : '', base.levelName].filter(Boolean).join(' · '),
      badgeLine: '',
      phase: 'done',
      word: '',
      ipa: '',
      meaningLines: [],
      badges: [],
      options: [],
      reveal: null,
      plan: null,
      frontHint: '',
      planNote: '',
      revealed: false,
      meaningText: '',
      exampleText: '',
      exampleZhText: '',
      collocText: '',
      rootsText: '',
      actionItems: [],
    }
  }

  const word = card.word || {}
  const mem = app.raw.mem?.[word.id] || null
  const badges = []
  if (card.tier === 3) badges.push('✨ 新词')
  else if (card.tier === 2) badges.push('📥 收藏')
  if (card.isRetry) badges.push(card.retryReason === 'fuzzy' ? '🤔 再看一次' : '😰 重训')
  if (mem && mem.e >= 3) badges.push(`🔥 错过 ${Math.round(mem.e)} 次`)

  let phase = 'front'
  if (reveal) phase = 'back'
  else if (card.mode === 'quiz') phase = 'quiz'

  const options = []
  if (phase === 'quiz') {
    try {
      const q = app.quiz()
      for (const o of q?.options || []) {
        // 词库里 meaning 常常自带词性（"vi. 跳水" / "vt. 驾驶"），再拼一次会变成 "v. vi. 跳水"。
        // 判定不能只比 pos 字符串（"v." 不是 "vi." 的前缀），要认「开头就是一个词性标记」。
        const meaning = String(o.meaning || o.word || '')
        const hasPos = /^(n|v|vt|vi|a|adj|adv|ad|prep|conj|pron|num|art|int|aux)\./i.test(meaning)
        const withPos = o.pos && !hasPos ? `${o.pos} ${meaning}` : meaning
        options.push({ label: withPos, value: o.id })
      }
    } catch {
      // 出题失败就退回三档自评，不把面板卡住
    }
  }

  const back = reveal
    ? {
        pos: reveal.pos || '',
        meaning: reveal.meaning || '',
        example: reveal.example || '',
        exampleZh: reveal.exampleZh || '',
        collocations: (reveal.collocations || []).slice(0, 4).join(' · '),
        roots: typeof reveal.roots === 'string' ? reveal.roots : '',
        // lastRevealResult / lastHuman 只在 lastReveal 是辨词揭晓时才有意义；
        // 它们不进快照（见 core/app.mjs 的 snapshotState），所以从原始状态取。
        quizCorrect: reveal.quiz ? app.raw?.lastRevealResult?.correct ?? null : null,
        quizLine: reveal.quiz ? app.raw?.lastHuman || '' : '',
      }
    : null

  // 释义按**词性**分行，不是按分号无脑拆。
  // 「vi.跳水；潜水；俯冲」是同一个词性的三个义项，拆成三行反而看不懂；
  // 「n.便宜货；vi.讨价还价」才是两个词性，该分两行 —— 照「不背单词」的排版。
  const meaningLines = groupByPos(String(back?.meaning || ''))

  return {
    ...base,
    // 顶部一行：进度 · 连续 · 等级，全部收进 progress 的说明行，
    // 不再各占一个 metric 卡片（截图里顶部就是一行 0/20）。
    topLine: [
      total > 0 ? `${done}/${total}` : '',
      base.streak > 0 ? t2(`${base.streak} 天连续`, `${base.streak}-day streak`) : '',
      base.levelName,
    ].filter(Boolean).join(' · '),
    badgeLine: badges.join(' · '),
    phase: options.length ? 'quiz' : phase,
    word: word.word || '',
    ipa: ipaText(word.ipa),
    meaningLines,
    badges,
    options,
    reveal: back,
    plan: plan ? { note: plan.note || '', action: plan.action || '' } : null,
    // 正面一句教学（照「不背单词」底部那两行灰字），背面就撤掉。
    frontHint: back
      ? ''
      : zhUi
        ? '瞬间想起词义，选「认识」；想了一下才想起，选「模糊」'
        : 'Instant recall → Know; took a moment → Fuzzy',
    planNote: back && plan?.note ? plan.note : '',
    revealed: !!back,
    // 下面这几个是展平后的字符串：视图里只放最终值，不放嵌套对象。
    meaningText: back ? meaningLines.join('\n') : '',
    exampleText: back ? back.example : '',
    exampleZhText: back ? back.exampleZh : '',
    collocText: back && back.collocations ? back.collocations : '',
    rootsText: back && back.roots ? back.roots : '',
    // 底部按钮：正面给三档，背面给「下一词 / 记错了」。
    // 用绑定数组而不是写死在视图里，这样正面背面能共用同一套布局。
    actionItems: back
      ? [
          { label: zhUi ? '下一词' : 'Next', action: 'next', style: 'primary' },
          { label: zhUi ? '记错了' : 'Missed', action: 'missed' },
        ]
      : [
          { label: zhUi ? '认识' : 'Know', action: 'known', style: 'primary' },
          { label: zhUi ? '模糊' : 'Fuzzy', action: 'fuzzy' },
          { label: zhUi ? '忘记了' : 'Forgot', action: 'forgot' },
        ],
  }
}

const POS_HEAD = /^\s*(n|v|vt|vi|a|adj|adv|ad|prep|conj|pron|num|art|int|interj|aux|abbr)\.\s*/i

/**
 * 把一条 meaning 按词性切成若干行。
 * 「vi.跳水；潜水；俯冲」→ ['vi. 跳水，潜水，俯冲']
 * 「n.便宜货；vi.讨价还价」→ ['n. 便宜货', 'vi. 讨价还价']
 * 没有词性标记的（补全词条）整条当一行。
 */
function groupByPos(meaning) {
  const parts = String(meaning || '').split(/[；;]/).map((x) => x.trim()).filter(Boolean)
  const lines = []
  for (const part of parts) {
    const m = part.match(POS_HEAD)
    if (m || lines.length === 0) {
      lines.push(m ? `${m[1]}. ${part.slice(m[0].length).trim()}` : part)
    } else {
      lines[lines.length - 1] += `，${part}`
    }
  }
  return lines.slice(0, 3)
}

/** project 里没有 caps，用内核状态里的语言判断不了中英；这里给个最小的二选一。 */
function t2(cn, en) {
  return zhUi ? cn : en
}

// ── 视图：今日面板 ───────────────────────────────────────────
//
// 版式照「不背单词」：
//   顶部一行 `0/20 · 3 天连续 · 初拾`（进度/连续/等级挤一行，不再各占一张卡片）
//   大字单词 → /音标/
//   中间：正面只有一句提示；点过评分后这里直接长出释义、例句、搭配（不是折叠）
//   底部：一行三档 —— 认识 / 模糊 / 忘记了；背面变成 下一词 / 记错了
//
// 为什么不用 accordion：折叠要点两下才能看到答案，而且展开会把底部按钮顶下去。
// 这里靠 data 里的字符串决定「中间那块有没有内容」，视图结构始终不变。
function todayView(_scope, caps) {
  return {
    v: 2,
    type: 'stack',
    accent: 'teal',
    children: [
      { type: 'progress', value: { $: 'data.percent' }, label: { $: 'data.topLine' }, tone: 'info' },
      { type: 'text', text: { $: 'data.word' }, style: { size: 'display', weight: 'bold' } },
      { type: 'text', text: { $: 'data.ipa' }, tone: 'muted' },
      { type: 'text', text: { $: 'data.badgeLine' }, tone: 'muted', style: { size: 'caption' } },
      { type: 'text', text: { $: 'data.meaningText' }, style: { size: 'title' } },
      { type: 'text', text: { $: 'data.exampleText' } },
      { type: 'text', text: { $: 'data.exampleZhText' }, tone: 'muted', style: { size: 'caption' } },
      { type: 'actions', items: { $: 'data.actionItems' } },
    ],
  }
}

// 辨词模式单独一版视图：选项是 options 组件，点一下就是一个动作。
function quizView(_scope, caps) {
  const zh = !String(caps?.locale || '').startsWith('en')
  const t = (cn, en) => (zh ? cn : en)
  return {
    v: 2,
    type: 'stack',
    title: t('辨词', 'Quiz'),
    accent: 'teal',
    children: [
      { type: 'text', text: { $: 'data.word' }, style: { size: 'display', weight: 'bold' } },
      { type: 'text', text: { $: 'data.ipa' }, tone: 'muted' },
      { type: 'text', text: t('下面哪个是它的意思？', 'Which one means it?'), tone: 'muted' },
      { type: 'options', id: 'quiz', options: { $: 'data.options' } },
      { type: 'actions', items: [{ label: t('跳过这题', 'Skip'), action: 'skip' }] },
    ],
  }
}

// 一轮走完：给三条出路（再背一轮 / 明天见 / 看进度），不是死角。
function doneView(_scope, caps) {
  const zh = !String(caps?.locale || '').startsWith('en')
  const t = (cn, en) => (zh ? cn : en)
  return {
    v: 2,
    type: 'stack',
    title: t('这一轮走完了', 'Round finished'),
    accent: 'green',
    children: [
      { type: 'metric', label: t('今天背了', 'Studied today'), value: { $: 'data.covered' }, tone: 'good' },
      { type: 'text', text: t('明天按遗忘曲线再见。', 'See them again on the forgetting curve.') },
      { type: 'actions', items: [
        { label: t('再背一轮', 'Another round'), action: 'restart' },
        { label: t('再来几个新词', 'More new words'), action: 'extend' },
        { label: t('看进度', 'Progress'), action: 'open-progress', style: 'primary' },
      ] },
    ],
  }
}

// ── 视图：进度面板 ───────────────────────────────────────────
function progressView(_scope, caps) {
  const zh = !String(caps?.locale || '').startsWith('en')
  const t = (cn, en) => (zh ? cn : en)
  return {
    v: 2,
    type: 'stack',
    title: t('进度', 'Progress'),
    accent: 'indigo',
    children: [
      {
        type: 'row',
        children: [
          { type: 'metric', label: t('等级', 'Level'), value: { $: 'data.levelName' }, caption: { $: 'data.levelExp' } },
          { type: 'metric', label: t('连续', 'Streak'), value: { $: 'data.streak' }, caption: t('天', 'days'), tone: 'good' },
          { type: 'metric', label: t('今日正确率', 'Accuracy'), value: { $: 'data.accuracy' }, caption: '%' },
        ],
      },
      { type: 'chart', kind: 'bar', categories: { $: 'data.heatKeys' }, series: [{ name: t('背过', 'Studied'), values: { $: 'data.heatValues' } }], unit: t('词', 'words'), caption: t('最近 30 天', 'Last 30 days') },
      { type: 'divider' },
      { type: 'text', text: t('顽固词', 'Stubborn words'), style: { size: 'subtitle', weight: 'semibold' } },
      { type: 'list', items: { $: 'data.stubborn' } },
    ],
  }
}

// ── 注册 ─────────────────────────────────────────────────────
export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    // 状态条：输入框上方一行「今日 3/20」。
    ctx.dshGo.strip('today-strip', (scope, emit, caps) => {
      let stop = null
      const push = () => {
        const app = readyApp
        if (!app) {
          emit({ text: String(caps?.locale || '').startsWith('en') ? 'Vocabulary' : '今日词汇', icon: 'book' })
          return
        }
        const d = project(app)
        const zh = !String(caps?.locale || '').startsWith('en')
        const text = d.total > 0 ? `${zh ? '今日' : 'Today'} ${d.covered}/${d.total}` : zh ? '今日词汇' : 'Vocabulary'
        emit({ text, icon: 'book', tone: d.finished ? 'good' : d.covered > 0 ? 'info' : 'muted' })
      }
      void core().then((app) => {
        readyApp = app
        push()
        stop = app.subscribe(push)
      }).catch(() => {})
      return () => stop?.()
    })

    // 面板 1：今日
    ctx.dshGo.panel('today', {
      view: (scope, caps) => {
        zhUi = !String(caps?.locale || '').startsWith('en')
        // 内核还没就绪时不要画「空状态」—— 视图只取一次，空状态会一直挂在那儿。
        // 直接给正面视图：绑定值先显示占位，数据一推上来就自动填上。
        const app = readyApp
        if (!app) return todayView(scope, caps)
        const d = project(app)
        if (d.phase === 'done') return doneView(scope, caps)
        if (d.phase === 'quiz') return quizView(scope, caps)
        return todayView(scope, caps)
      },
      data: (scope, emit, caps) => {
        zhUi = !String(caps?.locale || '').startsWith('en')
        let stop = null
        const push = () => {
          const app = readyApp
          if (!app) return
          const d = project(app)
          const heat = (app.state.stats?.heatmap || []).slice(-30)
          emit({
            ...d,
            heatKeys: heat.map((h) => String(h.key).slice(5)),
            heatValues: heat.map((h) => h.n || 0),
            stubborn: (app.state.stats?.stubborn || []).slice(0, 6).map((s) => ({
              title: s.w?.word || '',
              subtitle: s.w?.meaning || '',
              trailing: `${Math.round(s.e || 0)}`,
            })),
          })
        }
        void core().then((app) => {
          readyApp = app
          push()
          stop = app.subscribe(push)
        }).catch(() => {})
        return () => stop?.()
      },
      actions: {
        // 三档评分：答完先给答案（同一张卡），再点「下一张」才前进 —— 和网页版一致。
        forgot: () => rate(RATING.FORGOT),
        fuzzy: () => rate(RATING.FUZZY),
        known: () => rate(RATING.KNOWN),
        next: () => advance(),
        skip: () => advance(),
        // 背面「记错了」：内核的 reportFakeMastery —— 自评记住了但其实没记住。
        // 它会把错误计数 +2、下次强制走辨词，并在同一轮里再插一张。
        missed: () => {
          const app = readyApp
          if (!app) return { toast: '词库还在读' }
          const res = app.reportFakeMastery()
          if (!res) return { toast: '这张卡已经记过了' }
          app.next()
          return { refresh: true, toast: res.plan?.note || '记一笔，下次考你' }
        },
        quiz: (_scope, event) => {
          const app = readyApp
          if (!app) return { toast: '词库还在读' }
          const value = event?.value?.value
          if (typeof value !== 'string' || value === '') return { toast: '没选中选项' }
          try {
            const res = app.answerQuiz(value)
            return { refresh: true, toast: res?.correct ? '答对了' : '这次记混了' }
          } catch {
            return { toast: '这题没答上' }
          }
        },
        restart: () => {
          const app = readyApp
          if (!app) return { toast: '词库还在读' }
          try {
            app.restartRound()
            return { refresh: true, toast: '新的一轮' }
          } catch {
            return { toast: '这一轮开不起来' }
          }
        },
        extend: () => {
          const app = readyApp
          if (!app) return { toast: '词库还在读' }
          try {
            app.extendRound()
            return { refresh: true, toast: '又加了几个' }
          } catch {
            return { toast: '加不了更多了' }
          }
        },
        'open-progress': () => ({ open: 'panel:progress' }),
      },
    })

    // 面板 2：进度
    ctx.dshGo.panel('progress', {
      view: progressView,
      data: (scope, emit) => {
        let stop = null
        const push = () => {
          const app = readyApp
          if (!app) return
          const d = project(app)
          const heat = (app.state.stats?.heatmap || []).slice(-30)
          emit({
            ...d,
            heatKeys: heat.map((h) => String(h.key).slice(5)),
            heatValues: heat.map((h) => h.n || 0),
            stubborn: (app.state.stats?.stubborn || []).slice(0, 6).map((s) => ({
              title: s.w?.word || '',
              subtitle: s.w?.meaning || '',
              trailing: `${Math.round(s.e || 0)}`,
            })),
          })
        }
        void core().then((app) => {
          readyApp = app
          push()
          stop = app.subscribe(push)
        }).catch(() => {})
        return () => stop?.()
      },
    })
  })
}

// 当前已就绪的内核（视图与数据函数是同步的，拿不到就画空壳）。
let readyApp = null

function rate(rating) {
  const app = readyApp
  if (!app) return { toast: '词库还在读' }
  const payload = app.rate(rating)
  if (!payload) return { toast: '这张卡已经答过了' }
  return { refresh: true, toast: payload.plan?.note || '' }
}

function advance() {
  const app = readyApp
  if (!app) return { toast: '词库还在读' }
  const next = app.next()
  return { refresh: true, toast: next ? '' : '这一轮走完了' }
}
