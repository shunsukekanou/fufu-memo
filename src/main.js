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
  openGids: new Set(JSON.parse(localStorage.getItem('openGids') || '[]')), // 開いているお店の札
  armedGid: null,
  armedItem: null, // 「もう一度押すと削除」待ちの品物 // 「もう一度押すと削除」待ちのお店の札
  dragging: false,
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
  // 並びは、指で決めた順（sort_order）。小さいほど上
  return state.items.filter((i) => i.kind === kind && i.done === done).sort((a, b) => a.sort_order - b.sort_order)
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
      ${inTree && !i.done ? `<button class="idel ${state.armedItem === i.id ? 'armed' : ''}" data-act="idel" data-id="${i.id}" aria-label="この品物を消す">${state.armedItem === i.id ? '本当に消す？' : '✕'}</button>` : ''}
      ${i.done ? '' : `<div class="grip" data-grip="${i.id}" aria-label="つかんで動かすと、並びを変えられます" role="button">⠿</div>`}
    </div>`
}

/* 買い物は、お店ごとにまとめて、ツリーのように並べる */
const placeKey = (p) => String(p ?? '').normalize('NFKC').trim().toLowerCase()
const rankOf = (i) => i.shop_rank ?? Date.parse(i.created_at) / 1000
function shopGroups(list) {
  const map = new Map()
  for (const i of list) {
    const k = placeKey(i.place)
    if (!map.has(k)) map.set(k, { key: k, name: String(i.place ?? '').trim(), items: [], rank: rankOf(i) })
    const g = map.get(k)
    g.items.push(i)
    g.rank = Math.min(g.rank, rankOf(i))
  }
  // お店の並びは、指（またはMuse）で決めた順（shop_rank）。お店が決まっていないものは最後
  const groups = [...map.values()].sort((x, y) => x.rank - y.rank)
  return groups.filter((g) => g.key).concat(groups.filter((g) => !g.key))
}
const gidOf = (g) => g.key || '_none'
function groupHtml(g) {
  const gid = gidOf(g)
  const open = state.openGids.has(gid)
  const armed = state.armedGid === gid
  const name = g.key ? `🏬 ${esc(g.name)}` : 'お店を決めていないもの'
  return `<section class="group ${open ? 'open' : ''}" ${g.key ? `data-gkey="${esc(g.key)}"` : ''}>
    <div class="ghead">
      ${g.key ? `<div class="grip" data-ggrip="${esc(g.key)}" role="button" aria-label="お店ごと、つかんで動かすと、お店の順番を変えられます">⠿</div>` : ''}
      <button class="gtap" data-act="gtoggle" data-gid="${esc(gid)}" aria-expanded="${open}"><span class="gname">${name}</span><span class="gcount">残り${g.items.length}　${open ? '▾' : '▸'}</span></button>
      <button class="gadd" data-act="addto" data-place="${esc(g.name)}">＋ ここに足す</button>
      <button class="gchk" data-act="gcheck" data-gid="${esc(gid)}" aria-label="買い物済みにする"><span></span></button>
      <button class="gdel ${armed ? 'armed' : ''}" data-act="gdel" data-gid="${esc(gid)}" aria-label="このお店を丸ごと消す">${armed ? '本当に消す？' : '✕'}</button>
    </div>
    ${open ? `<div class="gkids">${g.items.map((i) => itemHtml(i, true)).join('')}</div>` : ''}
  </section>`
}

/* 買い物済み：お店と日にちごとの、灰色の札（開くと商品名だけのリスト） */
const dayLabel = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${'日月火水木金土'[d.getDay()]}）`
}
const dayKey = (iso) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}
function purchasedGroups() {
  const map = new Map()
  for (const i of state.items) {
    if (i.kind !== '買い物' || !i.done) continue
    const at = i.bought_at || i.updated_at
    const gid = `p|${placeKey(i.place)}|${dayKey(at)}`
    if (!map.has(gid)) map.set(gid, { gid, name: String(i.place ?? '').trim(), at, items: [] })
    const g = map.get(gid)
    g.items.push(i)
    if (at > g.at) g.at = at
  }
  const list = [...map.values()].sort((a, b) => b.at.localeCompare(a.at))
  list.forEach((g) => g.items.sort((a, b) => a.sort_order - b.sort_order))
  return list
}
function purchasedHtml(g) {
  const open = state.openGids.has(g.gid)
  const armed = state.armedGid === g.gid
  return `<section class="group alldone pcard ${open ? 'open' : ''}">
    <div class="ghead">
      <button class="gtap" data-act="gtoggle" data-gid="${esc(g.gid)}" aria-expanded="${open}"><span class="gname">🏬 ${esc(g.name || 'お店なし')}　${dayLabel(g.at)}</span><span class="gcount">${g.items.length}品　${open ? '▾' : '▸'}</span></button>
      <button class="gdel ${armed ? 'armed' : ''}" data-act="gdel" data-gid="${esc(g.gid)}" aria-label="この買い物の記録を消す">${armed ? '本当に消す？' : '✕'}</button>
    </div>
    ${open ? `<ul class="plist">${g.items.map((i) => `<li><span class="ptitle">${esc(i.title)}</span><button class="iback" data-act="iback" data-id="${i.id}">戻す</button></li>`).join('')}</ul>` : ''}
  </section>`
}

function renderMain() {
  const shop = state.tab === '買い物'
  const open = itemsOf(state.tab, false)
  const done = shop ? [] : itemsOf(state.tab, true)
  const bought = shop ? purchasedGroups() : []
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
      ${state.loaded && !open.length && !bought.length ? `<div class="empty">${esc(state.tab)}は、いまありません。<br>右下の「＋」で足せます。</div>` : ''}
      ${state.tab === '予定' && open.length > 1 ? '<button class="btn ghost sortdate" data-act="sortdate">日付の順に並べ直す</button>' : ''}
      ${state.tab === '買い物' ? shopGroups(open).map(groupHtml).join('') : open.map((i) => itemHtml(i)).join('')}
      ${bought.length ? `<h2 class="phead">買い物済み</h2>${bought.map(purchasedHtml).join('')}` : ''}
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
  if (act === 'sortdate') return sortByDate()
  if (act === 'gtoggle') {
    const gid = t.dataset.gid
    if (state.openGids.has(gid)) state.openGids.delete(gid)
    else state.openGids.add(gid)
    localStorage.setItem('openGids', JSON.stringify([...state.openGids]))
    return render()
  }
  if (act === 'gcheck') {
    return setDoneMany(shopItemsOf(t.dataset.gid).filter((i) => !i.done).map((i) => i.id), true)
  }
  if (act === 'idel') return deleteItem(t.dataset.id)
  if (act === 'iback') return setDoneMany([t.dataset.id], false)
  if (act === 'gback') {
    const g = purchasedGroups().find((x) => x.gid === t.dataset.gid)
    return g && setDoneMany(g.items.map((i) => i.id), false)
  }
  if (act === 'gdel') return deleteShop(t.dataset.gid)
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

/* ---------- お店の札ごとの操作 ---------- */
const shopItemsOf = (gid) => state.items.filter((i) => i.kind === '買い物' && (placeKey(i.place) || '_none') === gid)
async function setDoneMany(ids, val) {
  state.items.forEach((i) => {
    if (!ids.includes(i.id)) return
    i.done = val
    i.bought_at = val ? new Date().toISOString() : null
  })
  render()
  const { error } = await sb.from('items').update({ done: val }).in('id', ids)
  if (error) state.msg = { type: 'err', text: '済みの切り替えを保存できませんでした：' + error.message }
  await load()
}
let armItemTimer
async function deleteItem(id) {
  if (state.armedItem !== id) {
    state.armedItem = id
    clearTimeout(armItemTimer)
    armItemTimer = setTimeout(() => {
      state.armedItem = null
      render()
    }, 4000)
    return render()
  }
  clearTimeout(armItemTimer)
  state.armedItem = null
  state.items = state.items.filter((i) => i.id !== id)
  render()
  const { error } = await sb.from('items').delete().eq('id', id)
  if (error) state.msg = { type: 'err', text: '削除できませんでした：' + error.message }
  await load()
}

let armTimer
async function deleteShop(gid) {
  if (state.armedGid !== gid) {
    state.armedGid = gid
    clearTimeout(armTimer)
    armTimer = setTimeout(() => {
      state.armedGid = null
      render()
    }, 4000)
    return render()
  }
  clearTimeout(armTimer)
  state.armedGid = null
  const ids = gid.startsWith('p|')
    ? (purchasedGroups().find((x) => x.gid === gid)?.items ?? []).map((i) => i.id)
    : shopItemsOf(gid).filter((i) => !i.done).map((i) => i.id)
  state.items = state.items.filter((i) => !ids.includes(i.id))
  render()
  const { error } = await sb.from('items').delete().in('id', ids)
  if (error) state.msg = { type: 'err', text: '削除できませんでした：' + error.message }
  await load()
}

/* ---------- 指で並べ替え ---------- */
async function saveOrder(updates) {
  // updates: [{ids: [...], patch: {sort_order または shop_rank}}]
  updates.forEach((u) => u.ids.forEach((id) => {
    const it = state.items.find((x) => x.id === id)
    if (it) Object.assign(it, u.patch)
  }))
  render()
  const results = await Promise.all(updates.map((u) => sb.from('items').update(u.patch).in('id', u.ids)))
  const err = results.find((r) => r.error)
  if (err) state.msg = { type: 'err', text: '並びを保存できませんでした：' + err.error.message }
  await load()
}

async function sortByDate() {
  const list = itemsOf('予定', false)
  const orders = list.map((i) => i.sort_order).sort((a, b) => a - b)
  const byDate = [...list].sort((a, b) => (a.starts_at || '9999').localeCompare(b.starts_at || '9999'))
  await saveOrder(byDate.map((i, n) => ({ ids: [i.id], patch: { sort_order: orders[n] } })))
}

let drag = null
view.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.grip')
  if (!grip || drag) return
  e.preventDefault()
  const isGroup = grip.dataset.ggrip !== undefined
  const el = grip.closest(isGroup ? '.group' : '.item')
  const box = el.parentElement
  const sibs = [...box.children].filter((c) => (isGroup ? c.dataset.gkey !== undefined : c.classList.contains('item') && !c.classList.contains('done')))
  const idOf = (c) => (isGroup ? c.dataset.gkey : c.querySelector('.grip').dataset.grip)
  const idx = sibs.indexOf(el)
  const rects = sibs.map((c) => c.getBoundingClientRect())
  drag = { isGroup, el, sibs, idOf, idx, target: idx, startY: e.clientY, startScroll: window.scrollY, rects, pid: e.pointerId, lastY: e.clientY, gap: isGroup ? 10 : 8 }
  grip.setPointerCapture(e.pointerId)
  el.classList.add('dragging')
  state.dragging = true
})
function dragMove() {
  const d = drag
  if (!d) return
  const dy = d.lastY - d.startY + (window.scrollY - d.startScroll)
  d.el.style.transform = `translateY(${dy}px)`
  const myR = d.rects[d.idx]
  const center = myR.top + myR.height / 2 + dy
  let target = d.idx
  d.rects.forEach((r, j) => {
    if (j === d.idx) return
    const c = r.top + r.height / 2
    if (j < d.idx && center < c) target = Math.min(target, j)
    if (j > d.idx && center > c) target = Math.max(target, j)
  })
  d.target = target
  const shift = myR.height + d.gap
  d.sibs.forEach((c, j) => {
    if (j === d.idx) return
    let t = 0
    if (j < d.idx && j >= target) t = shift
    if (j > d.idx && j <= target) t = -shift
    c.style.transform = t ? `translateY(${t}px)` : ''
  })
}
view.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pid) return
  drag.lastY = e.clientY
  if (e.clientY < 90) window.scrollBy(0, -14)
  else if (e.clientY > window.innerHeight - 90) window.scrollBy(0, 14)
  dragMove()
})
async function dragEnd(commit) {
  const d = drag
  if (!d) return
  drag = null
  d.sibs.forEach((c) => (c.style.transform = ''))
  d.el.classList.remove('dragging')
  d.el.style.transform = ''
  state.dragging = false
  if (!commit || d.target === d.idx) return
  const myId = d.idOf(d.el)
  const order = d.sibs.map(d.idOf)
  order.splice(d.idx, 1)
  order.splice(d.target, 0, myId)
  const k = order.indexOf(myId)
  const mid = (prev, next) => (prev !== null && next !== null ? (prev + next) / 2 : prev !== null ? prev + 1 : next !== null ? next - 1 : 0)
  if (d.isGroup) {
    const groups = new Map(shopGroups(state.items.filter((i) => i.kind === '買い物')).map((g) => [g.key, g]))
    const rank = (key) => groups.get(key).rank
    const v = mid(k > 0 ? rank(order[k - 1]) : null, k < order.length - 1 ? rank(order[k + 1]) : null)
    // 済みの札も含めて、そのお店の札すべてに同じ順番を付ける
    const ids = state.items.filter((i) => i.kind === '買い物' && placeKey(i.place) === myId).map((i) => i.id)
    await saveOrder([{ ids, patch: { shop_rank: v } }])
  } else {
    const val = (id) => state.items.find((x) => x.id === id).sort_order
    const v = mid(k > 0 ? val(order[k - 1]) : null, k < order.length - 1 ? val(order[k + 1]) : null)
    await saveOrder([{ ids: [myId], patch: { sort_order: v } }])
  }
}
view.addEventListener('pointerup', (e) => drag && e.pointerId === drag.pid && dragEnd(true))
view.addEventListener('pointercancel', (e) => drag && e.pointerId === drag.pid && dragEnd(false))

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
  if (state.session && state.who && !document.hidden && !state.dragging && !sheetHost.innerHTML) load()
}, 15000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.session && state.who && !state.dragging && !sheetHost.innerHTML) load()
})
