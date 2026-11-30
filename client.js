/**
 * dsh-context-watch —— 浏览器半端
 *
 * 两个位置：
 *   1. 输入框下方（composer.dock）：只在「该提醒的时候」出现，平时不占地方
 *      - 当前会话过 75% → 黄色「偏高」
 *      - 当前会话过 90% → 红色「快满了」
 *      - 别的会话快满了 → 一行「另有 N 个会话超过 90%」
 *   2. 设置页「上下文哨兵」：所有会话的水位表 + 阈值可调
 *
 * 数据来自 Host 的只读快照 /ctxwatch/snapshot，5 秒轮询一次。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-context-watch',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/ctxwatch'

    const COLORS = {
      ok: '#3b82f6',
      warn: '#d97706',
      danger: '#dc2626',
      unknown: '#9aa0a6',
    }

    const CSS = `
[data-cw-dock]{display:flex;align-items:center;gap:8px;padding:2px 4px;font-size:11px;line-height:16px;
  color:var(--dsw-alias-label-tertiary,#9aa0a6);user-select:none;cursor:default;}
[data-cw-bar]{width:56px;height:4px;border-radius:2px;overflow:hidden;flex:none;
  background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.25));}
[data-cw-bar] i{display:block;height:100%;border-radius:2px;transition:width .3s ease,background .3s ease;}
[data-cw-pct]{font-variant-numeric:tabular-nums;font-weight:600;}
[data-cw-num]{font-variant-numeric:tabular-nums;opacity:.8;}
[data-cw-flag]{padding:0 6px;border-radius:999px;font-size:10px;line-height:15px;color:#fff;}
[data-cw-page]{display:flex;flex-direction:column;gap:16px;padding:2px 2px 8px;max-width:720px;}
[data-cw-head]{display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
[data-cw-title]{font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-cw-note]{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-cw-list]{display:flex;flex-direction:column;gap:8px;}
[data-cw-row]{display:grid;grid-template-columns:minmax(0,1fr) 110px 120px;align-items:center;gap:10px;
  padding:8px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.2));}
[data-cw-row] b{font-weight:600;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[data-cw-row] small{display:block;font-size:10px;color:var(--dsw-alias-label-tertiary,#9aa0a6);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
[data-cw-btn]{padding:5px 12px;border-radius:8px;cursor:pointer;font:inherit;font-size:12px;
  border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.28));
  background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14));color:inherit;}
[data-cw-btn]:disabled{opacity:.5;cursor:default;}
[data-cw-sliders]{display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:10px;
  border:1px solid var(--dsw-alias-border-default,rgba(128,128,128,.2));}
[data-cw-slider]{display:grid;grid-template-columns:96px minmax(0,1fr) 44px;align-items:center;gap:10px;font-size:12px;}
[data-cw-slider] input{width:100%;}
[data-cw-slider] span{font-variant-numeric:tabular-nums;text-align:right;}
`

    let cached = null
    let inflight = null

    async function loadSnapshot() {
      if (inflight) return inflight
      inflight = fetch(`${API}/snapshot?limit=50`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j && j.ok) cached = j; return cached })
        .catch(() => cached)
        .finally(() => { inflight = null })
      return inflight
    }

    async function saveConfig(patch) {
      const res = await fetch(`${API}/config`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res.json()
    }

    function useSnapshot(intervalMs = 5000) {
      const [snap, setSnap] = React.useState(cached)
      React.useEffect(() => {
        let alive = true
        const tick = () => { loadSnapshot().then((s) => { if (alive && s) setSnap(s) }) }
        tick()
        const t = setInterval(tick, intervalMs)
        return () => { alive = false; clearInterval(t) }
      }, [intervalMs])
      return snap
    }

    /** 当前会话 id：先看 props，再从 URL 里捞一个 uuid。 */
    function currentId(props) {
      const direct = props?.session?.id || props?.sessionId || props?.session?.sessionId
      if (direct) return String(direct)
      const hash = String(window.location.hash || '')
      const m = hash.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
      return m ? m[0] : ''
    }

    function pick(snap, props) {
      if (!snap || !Array.isArray(snap.sessions) || !snap.sessions.length) return null
      const id = currentId(props)
      if (id) {
        const hit = snap.sessions.find((s) => s.id === id || s.id.startsWith(id))
        if (hit) return hit
      }
      return null
    }

    function pctText(ratio) {
      return typeof ratio === 'number' && Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : '—'
    }
    function kText(n) {
      if (typeof n !== 'number' || !Number.isFinite(n)) return '—'
      return n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n))
    }
    function colorOf(level) { return COLORS[level] || COLORS.unknown }

    /** 输入框下方那条：平时不出现，越线才出现。 */
    function Dock(props) {
      const snap = useSnapshot(5000)
      if (!snap || !snap.config || snap.config.showInComposer === false) return null
      const item = pick(snap, props)
      const hot = (snap.sessions || []).filter((s) => s.level === 'warn' || s.level === 'danger')
      const selfHot = item && (item.level === 'warn' || item.level === 'danger')
      const others = hot.filter((s) => !item || s.id !== item.id)

      if (!selfHot && !others.length) return null

      const color = selfHot ? colorOf(item.level) : colorOf(others[0].level)
      const ratio = selfHot && typeof item.ratio === 'number' ? item.ratio : (others[0].ratio || 0)
      return h('div', {
        'data-cw-dock': '',
        title: selfHot
          ? `会话 ${item.id.slice(0, 8)} · ${kText(item.tokens)} / ${kText(item.window)}`
          : `另有 ${others.length} 个会话水位偏高`,
      },
        h('span', {}, selfHot ? '上下文' : '其他会话'),
        h('span', { 'data-cw-bar': '' },
          h('i', { style: { width: `${Math.min(100, Math.max(2, ratio * 100))}%`, background: color } })),
        h('span', { 'data-cw-pct': '', style: { color } }, pctText(ratio)),
        selfHot ? h('span', { 'data-cw-num': '' }, `${kText(item.tokens)} / ${kText(item.window)}`) : null,
        selfHot && item.level === 'danger' ? h('span', { 'data-cw-flag': '', style: { background: COLORS.danger } }, '快满了') : null,
        selfHot && item.level === 'warn' ? h('span', { 'data-cw-flag': '', style: { background: COLORS.warn } }, '偏高') : null,
        !selfHot ? h('span', { 'data-cw-flag': '', style: { background: color } }, `另有 ${others.length} 个`) : null,
      )
    }

    /** 设置页：所有会话 + 阈值。 */
    function Panel() {
      const snap = useSnapshot(5000)
      const [note, setNote] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [warn, setWarn] = React.useState(null)
      const [danger, setDanger] = React.useState(null)

      React.useEffect(() => {
        if (snap?.config && warn === null) {
          setWarn(Math.round(snap.config.warnRatio * 100))
          setDanger(Math.round(snap.config.dangerRatio * 100))
        }
      }, [snap, warn])

      const apply = async () => {
        setBusy(true)
        try {
          await saveConfig({ warnRatio: (warn || 75) / 100, dangerRatio: (danger || 90) / 100 })
          setNote(`已保存：${warn}% / ${danger}%`)
        } catch (e) {
          setNote(`保存失败：${e?.message || e}`)
        } finally {
          setBusy(false)
        }
      }

      const rows = (snap?.sessions || [])
      const warnPct = Math.round((snap?.config?.warnRatio ?? 0.75) * 100)
      const dangerPct = Math.round((snap?.config?.dangerRatio ?? 0.9) * 100)
      return h('div', { 'data-cw-page': '' },
        h('div', { 'data-cw-head': '' },
          h('div', { 'data-cw-title': '' }, `会话水位 · ${rows.length} 个`),
          h('button', { 'data-cw-btn': '', onClick: async () => { const s = await loadSnapshot(); setNote(s ? `已刷新 ${new Date().toLocaleTimeString()}` : '刷新失败') } }, '刷新'),
          note ? h('span', { 'data-cw-note': '' }, note) : null,
        ),
        h('div', { 'data-cw-note': '' },
          `偏高 ${warnPct}% · 快满 ${dangerPct}%，每 ${Math.round((snap?.config?.sampleMs ?? 15000) / 1000)} 秒采一次。`
          + '输入框下方那条只在越线时才出现。'),
        h('div', { 'data-cw-sliders': '' },
          h('div', { 'data-cw-slider': '' },
            h('label', {}, '偏高阈值'),
            h('input', { type: 'range', min: 40, max: 95, step: 1, value: warn ?? warnPct, onChange: (e) => setWarn(Number(e.target.value)) }),
            h('span', {}, `${warn ?? warnPct}%`),
          ),
          h('div', { 'data-cw-slider': '' },
            h('label', {}, '快满阈值'),
            h('input', { type: 'range', min: 50, max: 100, step: 1, value: danger ?? dangerPct, onChange: (e) => setDanger(Number(e.target.value)) }),
            h('span', {}, `${danger ?? dangerPct}%`),
          ),
          h('div', {},
            h('button', { 'data-cw-btn': '', disabled: busy, onClick: apply }, busy ? '保存中…' : '保存阈值'),
          ),
        ),
        rows.length === 0
          ? h('div', { 'data-cw-note': '' }, '还没有采到数据：会话要发过一次模型请求才有 token 数。')
          : h('div', { 'data-cw-list': '' }, rows.map((s) => {
            const color = colorOf(s.level)
            const ratio = typeof s.ratio === 'number' ? s.ratio : 0
            return h('div', { key: s.id, 'data-cw-row': '' },
              h('div', {},
                h('b', {}, s.title || s.id.slice(0, 12)),
                h('small', {}, s.id),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                h('span', { 'data-cw-bar': '', style: { flex: 1 } },
                  h('i', { style: { width: `${Math.min(100, Math.max(2, ratio * 100))}%`, background: color } })),
                h('span', { 'data-cw-pct': '', style: { color, fontSize: 12 } }, pctText(s.ratio)),
              ),
              h('div', { style: { textAlign: 'right', fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#9aa0a6)' } },
                `${kText(s.tokens)} / ${kText(s.window)}`),
            )
          })),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-context-watch')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'dsh-context-watch: 样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return

        slots.inject('conversation.composer.dock', () => slots.register(
          { name: 'conversation.composer.dock', id: 'context-watch', order: 40, label: '上下文水位' },
          (props) => h(Dock, props),
        ))

        slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: 'context-watch', order: 36, label: '上下文哨兵' },
          () => h(Panel),
        ))
      },
    }
  },
})
