import { SUPABASE_URL, SUPABASE_KEY } from './config.js'

// supabase-js は vendor/supabase.js（UMD 版）を index.html で先に読み込んでいる
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
const KINDS = ['買い物', '予定', 'メモ']
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

const state = {
  session: null,
  who: localStorage.getItem('who'),
  tab: localStorage.getItem('tab') || '買い物',
  items: [],
  showDone: false,
  loaded: false,
  msg: null, // { type: 'err'|'info', text }
  loginErr: '',
  busy: false,
}

const app = document.getElementById('app')
app.innerHTML = '<div id="view"></div><div id="sheetHost"></div>'
const view = document.getElementById('view')
const sheetHost = document.getElementById('sheetHost')

/* ---------- データ ---------- */
async function load() {
  const { data, error } = await sb.from('items').select('*').order('created_at', { ascending: false })
  if (error) {
    state.msg = { type: 'err', text: '読み込めませんでした：' + error.message }
  } else {
    state.items = data
    state.loaded = true
    if (state.msg && state.msg.type === 'err' && state.msg.text.startsWith('読み込めませんでした')) state.msg = null
  }
  render()
}

function itemsOf(kind, done) {
  const list = state.items.filter((i) => i.kind === kind && i.done === done)
  if (kind === '予定') {
    return list.sort((a, b) => (a.starts_at || '9999').localeCompare(b.starts_at || '9999'))
  }
  return list
}

function fmtDate(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const w = '日月火水木金土'[d.getDay()]
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()}（${w}）${hh}:${mm}`
}
function toLocalInput(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ---------- 画面 ---------- */
function render() {
  if (!state.session) return renderLogin()
  if (!state.who) return renderWho()
  renderMain()
}

function renderLogin() {
  view.innerHTML = `
    <div class="login">
      <h1>ふたりのメモ</h1>
      <p>夫婦だけで使う、買い物・予定・メモ帳です。</p>
      <form class="card" id="loginForm">
        <label class="field"><span>メールアドレス</span><input name="email" type="email" autocomplete="username" required /></label>
        <label class="field"><span>パスワード</span><input name="password" type="password" autocomplete="current-password" required /></label>
        ${state.loginErr ? `<div class="msg err" style="margin:8px 0 0">${esc(state.loginErr)}</div>` : ''}
        <div class="row"><button class="btn" type="submit">${state.busy ? 'ログイン中…' : 'ログイン'}</button></div>
      </form>
    </div>`
  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = new FormData(e.target)
    state.busy = true
    state.loginErr = ''
    renderLogin()
    const { error } = await sb.auth.signInWithPassword({ email: String(f.get('email')).trim(), password: String(f.get('password')) })
    state.busy = false
    if (error) {
      state.loginErr = 'ログインできませんでした。メールアドレスとパスワードを確かめてください。'
      renderLogin()
    }
  })
}

function renderWho() {
  const cur = localStorage.getItem('who') || ''
  view.innerHTML = `
    <div class="login">
      <h1>あなたの名前を入れてください</h1>
      <p>書いた人として、メモに残ります。あとから変えられます。</p>
      <form class="card" id="whoForm">
        <label class="field"><span>名前（20文字まで）</span><input name="name" required maxlength="20" value="${esc(cur)}" autocomplete="off" /></label>
        <div id="whoErr"></div>
        <div class="row">
          ${cur ? '<button type="button" class="btn ghost" id="whoCancel">やめる</button>' : ''}
          <button class="btn" type="submit">決める</button>
        </div>
      </form>
    </div>`
  const finish = (name) => {
    state.who = name
    state.naming = false
    localStorage.setItem('who', name)
    render()
    load()
    setTimeout(() => {
      if (state.msg && state.msg.type === 'info') {
        state.msg = null
        render()
      }
    }, 6000)
  }
  const cancel = document.getElementById('whoCancel')
  if (cancel) cancel.addEventListener('click', () => finish(cur))
  document.getElementById('whoForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    const name = String(new FormData(e.target).get('name')).trim()
    if (!name) return
    // 別の端末でも同じ名前が使えるように、ログイン情報にも残す（失敗しても、この端末では使える）
    const { error } = await sb.auth.updateUser({ data: { name } })
    if (error) state.msg = { type: 'info', text: 'この端末には名前を保存しました（ほかの端末への保存はできませんでした）。' }
    finish(name)
  })
}

// ログイン情報に名前が残っていれば、この端末でも使う（名前を直している最中は上書きしない）
function adoptNameFromSession(session) {
  const m = session?.user?.user_metadata?.name
  if (m && !state.who && !state.naming) {
    state.who = m
    localStorage.setItem('who', m)
  }
}

function itemHtml(i, inTree) {
  const meta = []
  if (i.kind === '買い物') {
    if (i.quantity) meta.push(esc(i.quantity))
    if (i.place && !inTree) meta.push(esc(i.place))
  } else if (i.kind === '予定') {
    if (i.starts_at) meta.push(fmtDate(i.starts_at))
    if (i.place) meta.push(esc(i.place))
  }
  return `
    <div class="item ${i.done ? 'done' : ''}">
      <button class="chk" data-act="toggle" data-id="${i.id}" aria-label="${i.done ? '済みを戻す' : '済みにする'}"><span>${i.done ? '✓' : ''}</span></button>
      <button class="body" data-act="edit" data-id="${i.id}">
        <div class="title">${esc(i.title)}<span class="by">${esc(i.author)}</span></div>
        ${meta.length ? `<div class="meta">${meta.join('　')}</div>` : ''}
      </button>
    </div>`
}

/* 買い物は、お店ごとにまとめて、ツリーのように並べる */
const placeKey = (p) => String(p ?? '').normalize('NFKC').trim().toLowerCase()
function shopGroups(list) {
  const map = new Map()
  // 古い順に見て、お店の並びと中の並びを安定させる（足したものは一番下に付く）
  for (const i of [...list].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const k = placeKey(i.place)
    if (!map.has(k)) map.set(k, { key: k, name: String(i.place ?? '').trim(), items: [] })
    map.get(k).items.push(i)
  }
  const groups = [...map.values()]
  // お店が決まっていないものは、最後にまとめる
  return groups.filter((g) => g.key).concat(groups.filter((g) => !g.key))
}
function groupHtml(g) {
  const head = g.key
    ? `<button class="ghead" data-act="addto" data-place="${esc(g.name)}"><span class="gname">🏬 ${esc(g.name)}</span><span class="gadd">＋ ここに足す（${g.items.length}）</span></button>`
    : `<div class="ghead plain"><span class="gname">お店を決めていないもの</span></div>`
  return `<section class="group">${head}<div class="gkids">${g.items.map((i) => itemHtml(i, true)).join('')}</div></section>`
}

function renderMain() {
  const open = itemsOf(state.tab, false)
  const done = itemsOf(state.tab, true)
  const counts = Object.fromEntries(KINDS.map((k) => [k, itemsOf(k, false).length]))
  view.innerHTML = `
    <header class="top">
      <div class="top-row">
        <h1>ふたりのメモ</h1>
        <button class="who" data-act="who">${esc(state.who)} として使用中</button>
      </div>
      <nav class="tabs">
        ${KINDS.map((k) => `<button class="tab ${k === state.tab ? 'on' : ''}" data-tab="${k}">${k}<span class="n">${state.loaded ? counts[k] : ''}</span></button>`).join('')}
      </nav>
    </header>
    ${state.msg ? `<div class="msg ${state.msg.type}">${esc(state.msg.text)}</div>` : ''}
    <main class="list">
      ${!state.loaded ? '<div class="empty">読み込み中…</div>' : ''}
      ${state.loaded && !open.length ? `<div class="empty">${esc(state.tab)}は、いまありません。<br>右下の「＋」で足せます。</div>` : ''}
      ${state.tab === '買い物' ? shopGroups(open).map(groupHtml).join('') : open.map((i) => itemHtml(i)).join('')}
      ${done.length ? `<button class="btn ghost more" data-act="showdone">${state.showDone ? '済みを隠す' : `済み ${done.length}件を見る`}</button>` : ''}
      ${state.showDone ? done.map((i) => itemHtml(i)).join('') : ''}
    </main>
    <button class="fab" data-act="add" aria-label="追加">＋</button>`
}

/* ---------- 入力シート ---------- */
function openSheet(item, preset) {
  const editing = !!item
  const kind = item ? item.kind : preset ? preset.kind : state.tab
  sheetHost.innerHTML = `
    <div class="scrim" id="scrim">
      <form class="sheet" id="sheetForm">
        <h2>${editing ? 'なおす' : preset?.place ? `${esc(preset.place)}に足す` : '足す'}</h2>
        <p class="lead">${editing ? `書いた人：${esc(item.author)}` : `書いた人：${esc(state.who)}`}</p>
        <div class="chips" id="kindChips">
          ${KINDS.map((k) => `<button type="button" class="chip ${k === kind ? 'on' : ''}" data-kind="${k}">${k}</button>`).join('')}
        </div>
        <label class="field"><span id="titleLabel"></span><input name="title" required maxlength="200" value="${esc(item?.title)}" autocomplete="off" /></label>
        <label class="field" id="fQty"><span>数（例：2個）</span><input name="quantity" maxlength="50" value="${esc(item?.quantity)}" autocomplete="off" /></label>
        <label class="field" id="fPlace"><span id="placeLabel"></span><input name="place" maxlength="100" value="${esc(item ? item.place : preset?.place)}" autocomplete="off" /></label>
        <label class="field" id="fWhen"><span>日時</span><input name="starts_at" type="datetime-local" value="${toLocalInput(item?.starts_at)}" /></label>
        <div id="sheetErr"></div>
        <div class="row">
          <button type="button" class="btn ghost" id="cancelBtn">やめる</button>
          <button type="submit" class="btn" id="saveBtn">保存</button>
        </div>
        ${editing ? '<div class="row"><button type="button" class="btn danger" id="delBtn">削除する</button></div>' : ''}
      </form>
    </div>`
  let curKind = kind
  const form = document.getElementById('sheetForm')
  const sync = () => {
    document.getElementById('titleLabel').textContent = curKind === '買い物' ? '品物' : curKind === '予定' ? '予定の名前' : 'メモ'
    document.getElementById('placeLabel').textContent = curKind === '買い物' ? '店' : '場所'
    document.getElementById('fQty').style.display = curKind === '買い物' ? '' : 'none'
    document.getElementById('fPlace').style.display = curKind === 'メモ' ? 'none' : ''
    document.getElementById('fWhen').style.display = curKind === '予定' ? '' : 'none'
    document.querySelectorAll('#kindChips .chip').forEach((c) => c.classList.toggle('on', c.dataset.kind === curKind))
  }
  sync()
  document.querySelectorAll('#kindChips .chip').forEach((c) =>
    c.addEventListener('click', () => {
      curKind = c.dataset.kind
      sync()
    }),
  )
  const close = () => (sheetHost.innerHTML = '')
  document.getElementById('cancelBtn').addEventListener('click', close)
  document.getElementById('scrim').addEventListener('click', (e) => {
    if (e.target.id === 'scrim') close()
  })
  const showErr = (t) => (document.getElementById('sheetErr').innerHTML = `<div class="msg err" style="margin:8px 0 0">${esc(t)}</div>`)

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = new FormData(form)
    const title = String(f.get('title')).trim()
    if (!title) return showErr('名前を入れてください。')
    const whenRaw = String(f.get('starts_at') || '')
    const row = {
      kind: curKind,
      title,
      quantity: curKind === '買い物' ? String(f.get('quantity')).trim() || null : null,
      place: curKind === 'メモ' ? null : String(f.get('place')).trim() || null,
      starts_at: curKind === '予定' && whenRaw ? new Date(whenRaw).toISOString() : null,
    }
    const btn = document.getElementById('saveBtn')
    btn.disabled = true
    btn.textContent = '保存中…'
    const q = editing ? sb.from('items').update(row).eq('id', item.id) : sb.from('items').insert({ ...row, author: state.who })
    const { error } = await q
    if (error) {
      btn.disabled = false
      btn.textContent = '保存'
      return showErr('保存できませんでした：' + error.message)
    }
    state.tab = curKind
    localStorage.setItem('tab', curKind)
    close()
    await load()
  })

  if (editing) {
    const del = document.getElementById('delBtn')
    let armed = false
    let timer
    del.addEventListener('click', async () => {
      if (!armed) {
        armed = true
        del.textContent = 'もう一度押すと、削除します'
        del.classList.add('armed')
        timer = setTimeout(() => {
          armed = false
          del.textContent = '削除する'
          del.classList.remove('armed')
        }, 4000)
        return
      }
      clearTimeout(timer)
      const { error } = await sb.from('items').delete().eq('id', item.id)
      if (error) return showErr('削除できませんでした：' + error.message)
      close()
      await load()
    })
  }
  if (!editing) form.querySelector('input[name=title]').focus()
}

/* ---------- 操作 ---------- */
view.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-act],[data-tab]')
  if (!t) return
  if (t.dataset.tab) {
    state.tab = t.dataset.tab
    state.showDone = false
    localStorage.setItem('tab', state.tab)
    return render()
  }
  const act = t.dataset.act
  if (act === 'add') return openSheet(null)
  if (act === 'addto') return openSheet(null, { kind: '買い物', place: t.dataset.place })
  if (act === 'showdone') {
    state.showDone = !state.showDone
    return render()
  }
  if (act === 'who') {
    state.who = null
    state.naming = true
    return render()
  }
  const item = state.items.find((i) => i.id === t.dataset.id)
  if (!item) return
  if (act === 'edit') return openSheet(item)
  if (act === 'toggle') {
    const next = !item.done
    item.done = next // すぐ画面に反映
    render()
    const { error } = await sb.from('items').update({ done: next }).eq('id', item.id)
    if (error) {
      item.done = !next
      state.msg = { type: 'err', text: '済みの切り替えを保存できませんでした：' + error.message }
    }
    await load()
  }
})

/* ---------- 起動 ---------- */
sb.auth.onAuthStateChange((_ev, session) => {
  const was = !!state.session
  state.session = session
  adoptNameFromSession(session)
  if (session && !was) {
    render()
    load()
  } else if (!session) {
    state.items = []
    state.loaded = false
    render()
  }
})
sb.auth.getSession().then(({ data }) => {
  state.session = data.session
  adoptNameFromSession(data.session)
  render()
  if (data.session && state.who) load()
})

// 相手や Muse が足したものを、開いたまま・戻ったときに拾う
setInterval(() => {
  if (state.session && state.who && !document.hidden && !sheetHost.innerHTML) load()
}, 15000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.session && state.who && !sheetHost.innerHTML) load()
})
