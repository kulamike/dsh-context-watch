/**
 * dsh-context-watch —— 上下文哨兵（Host 半）
 *
 * 做三件事：
 *   1. 每隔 sampleMs 扫一遍所有活着的会话，用 tokenMeter 读「已用 / 窗口」；
 *   2. 把结果缓存在内存里，给浏览器半端一个只读快照（/ctxwatch/snapshot）；
 *   3. 快满时挂一节 systemPrompt，让模型自己也知道该压缩/换会话了。
 *
 * 只读：不改会话、不动日志，最坏情况是数字不准，不会弄坏任何东西。
 */

const DEFAULTS = {
  enabled: true,
  warnRatio: 0.75,
  dangerRatio: 0.9,
  sampleMs: 15000,
  showInComposer: true,
  promptHint: true,
}

const ROUTE = '/ctxwatch'

/** 一个会话最近一次采样。 */
function blank(id) {
  return {
    id,
    title: '',
    tokens: null,
    window: null,
    ratio: null,
    level: 'unknown',
    at: 0,
    seen: 0,
  }
}

function levelOf(ratio, warn, danger) {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return 'unknown'
  if (ratio >= danger) return 'danger'
  if (ratio >= warn) return 'warn'
  return 'ok'
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function apply(root, rawConfig = {}) {
  const config = {
    ...DEFAULTS,
    ...(rawConfig && typeof rawConfig === 'object' ? rawConfig : {}),
    warnRatio: clampNumber(rawConfig?.warnRatio, DEFAULTS.warnRatio, 0.1, 0.99),
    dangerRatio: clampNumber(rawConfig?.dangerRatio, DEFAULTS.dangerRatio, 0.1, 1),
    sampleMs: clampNumber(rawConfig?.sampleMs, DEFAULTS.sampleMs, 3000, 600000),
  }
  if (config.dangerRatio <= config.warnRatio) config.dangerRatio = Math.min(1, config.warnRatio + 0.1)

  /** sessionId -> 采样 */
  const samples = new Map()
  /** 上一轮的告警等级，用来只报「新越线」 */
  const lastLevel = new Map()
  let timer = null
  let lastSampleAt = 0
  /** 最近有动静的会话：做任务时它才是「当前」的那个 */
  let activeId = ''

  const ctxOf = () => root

  function getService(ctx, key) {
    try {
      if (ctx && typeof ctx.get === 'function') {
        const got = ctx.get(key)
        if (got) return got
      }
    } catch { /* 没有就算了 */ }
    try {
      return ctx ? ctx[key] : undefined
    } catch { return undefined }
  }

  /** 读一次所有会话的水位。 */
  function sample() {
    const ctx = ctxOf()
    const sessions = getService(ctx, 'sessions')
    const meter = getService(ctx, 'tokenMeter')
    const sessionTitle = getService(ctx, 'sessionTitle')
    if (!sessions || typeof sessions.list !== 'function') return
    if (!meter || typeof meter.contextPressure !== 'function') return

    let list = []
    try { list = sessions.list() || [] } catch { return }

    const now = Date.now()
    lastSampleAt = now
    const alive = new Set()

    for (const session of list) {
      const id = String(session?.id ?? session?.sessionId ?? '')
      if (!id) continue
      alive.add(id)
      let pressure = null
      try { pressure = meter.contextPressure(session) } catch { pressure = null }
      const tokens = Number(pressure?.pressureTokens)
      const window = Number(pressure?.contextWindow)
      const has = Number.isFinite(tokens) && tokens > 0
      const ratio = has && Number.isFinite(window) && window > 0 ? tokens / window : null
      let title = ''
      try { title = String(sessionTitle?.get?.(session)?.title ?? '') } catch { /* 没标题也能用 */ }
      const prev = samples.get(id) || blank(id)
      const next = {
        ...prev,
        id,
        title: title || String(session?.title ?? prev.title ?? ''),
        tokens: has ? tokens : prev.tokens,
        window: Number.isFinite(window) && window > 0 ? window : prev.window,
        ratio: ratio ?? prev.ratio,
        at: has ? now : prev.at,
        seen: now,
      }
      next.level = levelOf(next.ratio, config.warnRatio, config.dangerRatio)
      samples.set(id, next)

      // 只对「刚越线」记一条日志，避免每 15 秒刷屏
      const before = lastLevel.get(id) || 'ok'
      if (next.level !== before) {
        lastLevel.set(id, next.level)
        if (next.level === 'danger' || next.level === 'warn') {
          try {
            ctx.logger?.('context-watch')?.warn?.(
              `[context-watch] ${id.slice(0, 8)} 上下文 ${(next.ratio * 100).toFixed(0)}%（${next.level}）`,
            )
          } catch { /* 没 logger 就算了 */ }
        }
      }
    }

    // 已经不在内存里的会话，留 10 分钟再清，免得刷新页面时闪一下
    for (const [id, item] of samples) {
      if (!alive.has(id) && now - item.seen > 10 * 60 * 1000) samples.delete(id)
    }

  }

  /** 做任务时的告警文本：每一步都会重算，越线就在 prompt 里出现。 */
  function taskWarning() {
    if (!config.enabled || !config.promptHint) return ''
    const list = [...samples.values()].filter((s) => s.tokens !== null)
    if (!list.length) return ''
    const hot = list.filter((s) => s.level === 'warn' || s.level === 'danger')
    if (!hot.length) return ''
    hot.sort((a, b) => (b.ratio || 0) - (a.ratio || 0))
    const active = samples.get(activeId)
    const focus = active && active.level !== 'ok' ? active : hot[0]
    const pct = Math.round((focus.ratio || 0) * 100)
    const left = focus.window && focus.tokens ? Math.max(0, focus.window - focus.tokens) : null
    const head = `⚠ 上下文告警：${focus === active ? '本会话' : '有会话'}已用 ${pct}%`
      + `${left !== null ? `（剩 ${Math.round(left / 1000)}k）` : ''}`
      + `${hot.length > 1 ? `，另有 ${hot.length - 1} 个会话也偏高` : ''}。`
    const advice = focus.level === 'danger'
      ? '再做几步就会撞上限：先把中间结果落盘（写文件/提交）、把当前这一段收尾，然后压缩上下文或另开会话继续。不要在这个会话里再展开新的大任务。'
      : '已经过半程：接下来别一次性读大文件或整段输出，长任务分段写盘、分段交付，给自己留出收尾的余量。'
    return head + advice
  }
  /** 快照：给浏览器半端。 */
  function snapshot(limit = 50) {
    const list = [...samples.values()]
      .filter((s) => s.tokens !== null)
      .sort((a, b) => (b.ratio || 0) - (a.ratio || 0))
      .slice(0, limit)
      .map((s) => ({
        id: s.id,
        title: s.title,
        tokens: s.tokens,
        window: s.window,
        ratio: s.ratio,
        level: s.level,
        at: s.at,
      }))
    return {
      ok: true,
      at: lastSampleAt,
      config: {
        warnRatio: config.warnRatio,
        dangerRatio: config.dangerRatio,
        sampleMs: config.sampleMs,
        showInComposer: config.showInComposer,
      },
      sessions: list,
    }
  }

  function textReport(limit = 12) {
    const snap = snapshot(limit)
    if (!snap.sessions.length) return '还没有采到水位（会话刚开始或模型还没发过请求）。'
    const lines = snap.sessions.map((s) => {
      const pct = s.ratio === null ? '—' : `${(s.ratio * 100).toFixed(0)}%`
      const tok = s.tokens === null ? '—' : `${Math.round(s.tokens / 1000)}k`
      const win = s.window === null ? '—' : `${Math.round(s.window / 1000)}k`
      const flag = s.level === 'danger' ? '⚠ 快满' : s.level === 'warn' ? '· 偏高' : ''
      return `${s.id.slice(0, 8)}  ${pct.padStart(4)}  ${tok}/${win}  ${flag}`.trimEnd()
    })
    return `上下文水位（阈 ${Math.round(config.warnRatio * 100)}% / ${Math.round(config.dangerRatio * 100)}%）\n`
      + lines.join('\n')
  }

  function start() {
    if (timer) return
    if (!config.enabled) return
    sample()
    timer = setInterval(() => {
      try { sample() } catch { /* 单次失败不影响下一次 */ }
    }, config.sampleMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null }
  }

  // 服务就绪后再起，避免启动时 tokenMeter 还没挂上
  root.inject(['sessions', 'tokenMeter'], (ctx) => {
    start()
    ctx.effect(() => () => stop(), 'dsh-context-watch: 采样定时器')
  })

  // 做任务时的实时告警：每步都会重算，越线就出现在 prompt 里
  root.inject(['systemPrompt'], (ctx) => {
    const sp = getService(ctx, 'systemPrompt')
    if (!sp || typeof sp.context !== 'function') return
    try {
      ctx.effect(() => sp.context({
        name: 'context-watch',
        order: 950,
        text: () => taskWarning(),
      }), 'dsh-context-watch: 上下文告警')
    } catch { /* 注册失败就只剩工具和 dock */ }
  })

  // 记下最近在动的会话，告警时优先报它
  try {
    root.on('session/event', (payload) => {
      const id = payload?.session?.id ?? payload?.sessionId ?? payload?.session
      if (typeof id === 'string' && id) activeId = id
    })
  } catch { /* 没这个事件就算了 */ }
  // 工具：让模型能主动查
  root.inject(['tools'], (ctx) => {
    ctx.tools.register({
      name: 'context_status',
      description: [
        '看每个会话的上下文水位（已用 token / 窗口 / 百分比）。',
        '不用参数；需要判断「是不是该压缩上下文了」时调它。',
        '返回按占用率从高到低排的表，⚠ 标记的会话已经接近上限。',
      ].join(''),
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '最多列几个会话，默认 12。' },
          format: { type: 'string', enum: ['text', 'json'], description: 'text 给人看；json 给结构化。' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'text'],
          properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
        },
        render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
      },
      execute: async (args) => {
        const limit = clampNumber(args?.limit, 12, 1, 100)
        sample()
        if (args?.format === 'json') return { ok: true, text: JSON.stringify(snapshot(limit), null, 2) }
        return { ok: true, text: textReport(limit) }
      },
    })
  })

  // HTTP：浏览器半端轮询
  root.inject(['webServer'], (ctx) => {
    const server = getService(ctx, 'webServer')
    if (!server || typeof server.register !== 'function') return
    const json = (res, code, body) => {
      const payload = JSON.stringify(body)
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(payload)
    }
    try {
      ctx.effect(() => server.register({
        kind: 'prefix',
        path: ROUTE,
        handler: (req, res) => {
          const url = new URL(req.url || '/', 'http://127.0.0.1')
          if (url.pathname === `${ROUTE}/snapshot`) {
            sample()
            return json(res, 200, snapshot(clampNumber(url.searchParams.get('limit'), 50, 1, 200)))
          }
          if (url.pathname === `${ROUTE}/config` && req.method === 'GET') {
            return json(res, 200, { ok: true, config })
          }
          if (url.pathname === `${ROUTE}/config` && req.method === 'POST') {
            let body = ''
            req.on('data', (chunk) => { body += chunk; if (body.length > 20000) req.destroy() })
            req.on('end', () => {
              let patch = {}
              try { patch = JSON.parse(body || '{}') } catch { return json(res, 400, { ok: false, error: 'bad json' }) }
              if (patch.warnRatio !== undefined) config.warnRatio = clampNumber(patch.warnRatio, config.warnRatio, 0.05, 0.98)
              if (patch.dangerRatio !== undefined) config.dangerRatio = clampNumber(patch.dangerRatio, config.dangerRatio, 0.05, 1)
              if (config.dangerRatio <= config.warnRatio) config.dangerRatio = Math.min(1, config.warnRatio + 0.05)
              if (patch.sampleMs !== undefined) config.sampleMs = clampNumber(patch.sampleMs, config.sampleMs, 3000, 600000)
              if (patch.showInComposer !== undefined) config.showInComposer = !!patch.showInComposer
              if (patch.promptHint !== undefined) config.promptHint = !!patch.promptHint
              for (const item of samples.values()) item.level = levelOf(item.ratio, config.warnRatio, config.dangerRatio)
              json(res, 200, { ok: true, config })
            })
            return
          }
          return json(res, 404, { ok: false, error: 'not found' })
        },
      }), 'dsh-context-watch: /ctxwatch')
    } catch { /* 没有 webServer 时工具仍然可用 */ }
  })
}
