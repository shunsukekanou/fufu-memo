// 公開用の設定。publishable key は「公開して安全な種類」。強い鍵・Muse の鍵は絶対に入れない。
// 鍵は同じフォルダの key.txt に、1行だけ入れる。
export const SUPABASE_URL = "https://nnjwxpbxxyeitapxgyje.supabase.co"
export const SUPABASE_KEY = (await (await fetch(new URL('./key.txt', import.meta.url), { cache: 'no-store' })).text()).trim()
