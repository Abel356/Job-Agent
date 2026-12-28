import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const toronto = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' })
const gta = /\b(toronto|gta|mississauga|brampton|markham|vaughan|richmond hill|oakville|burlington|pickering|ajax|whitby|oshawa|scarborough|etobicoke|north york|newmarket|milton|aurora|caledon|halton|durham|york region)\b/i
const junior = /\b(new|recent|fresh|college|university|20\d\d)[- ]grad|\b(graduate|junior|entry[- ]level|early (?:in )?career|early talent|campus|associate|sde [i1]|(?:engineer|developer|analyst|scientist) (?:i|1))\b/i
const exclude = /\b(senior|sr|principal|staff|lead|manager|director|head|architect|intern(?:ship)?|co[- ]?op|phd|postdoc|ii|iii|iv)\b/i
const tech = /\b(software|developer|sde|sdet|full[- ]?stack|front[- ]?end|back[- ]?end|devops|cloud|site reliability|sre|qa|quality assurance|test (?:automation|engineer)|machine learning|ml|ai|artificial intelligence|data (?:engineer|scientist|analyst|analytics|science)|business intelligence|bi|analytics engineer|data & analytics)\b/i

function key(address) {
  const url = new URL(address)
  if (url.protocol !== 'https:' || url.username || url.password) return ''
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(apply|application)$/i, '')
  const id = url.searchParams.get('gh_jid') || url.searchParams.get('jobId')
  return (url.hostname + path + (id ? '/' + id : '')).toLowerCase()
}

function recent(value, now) {
  const date = typeof value === 'string' ? value.slice(0, 10) : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const time = Date.parse(date)
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) return false
  const age = Date.parse(toronto.format(now)) - time
  return age >= 0 && age <= 7 * 86400000
}

function postings(html) {
  const matches = []
  for (const block of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data
    try { data = JSON.parse(block[1]) } catch { continue }
    for (const item of [data].flat()) {
      for (const entry of [item, ...[item?.['@graph']].flat()]) {
        if ([entry?.['@type']].flat().includes('JobPosting')) matches.push(entry)
      }
    }
  }
  return matches
}

async function verify(job, now, request) {
  const response = await request(job.apply_url, { signal: AbortSignal.timeout(15000) })
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return
  const final = new URL(response.url)
  if (!key(final) || final.pathname.split('/').filter(Boolean).length < 2) return
  const original = new URL(job.apply_url)
  if (final.hostname === original.hostname && key(final) !== key(original)) return
  const html = await response.text()
  const visible = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  if (/job (?:is |has been )?(?:closed|filled|expired|not found)|no longer (?:available|accepting)|page not found|position has been filled|access denied/i.test(visible)) return
  const entries = postings(html)
  const posting = entries.find(p => String(p.title).toLowerCase() === job.position.toLowerCase()) || (entries.length === 1 ? entries[0] : null)
  if (entries.length && !posting) return
  if (posting?.validThrough && Date.parse(posting.validThrough) < now.getTime()) return
  const date = posting?.datePosted || job.posting_date
  if (!recent(date, now)) return
  if (!/\b(apply|application form|submit application|upload resume)\b/i.test(visible) && posting?.directApply !== true) return
  return { ...job, posting_date: date.slice(0, 10) }
}

export async function findMatches(employers, simplify, seen, now, request = fetch) {
  const grads = simplify.filter(j => j.priority_rank === 0 && j.source_label === 'New graduate')
  const gradKeys = new Set(grads.map(j => key(j.apply_url)))
  const candidates = new Map()
  for (const job of [...employers, ...grads]) {
    const id = key(job.apply_url)
    if (!id || seen.has(id) || candidates.has(id) || exclude.test(job.position) || !tech.test(job.position)) continue
    if (!gradKeys.has(id) && !junior.test(job.position)) continue
    if (job.posting_date && !recent(job.posting_date, now)) continue
    // Simplify dates are useful for discovery only. Require employer metadata.
    candidates.set(id, job.source_id ? job : { ...job, posting_date: '' })
  }
  const matches = []
  for (const [id, job] of candidates) {
    try {
      const match = await verify(job, now, request)
      if (match) matches.push({ ...match, id })
    } catch (error) {
      console.warn('Could not verify', job.company, error.message)
    }
  }
  return matches.sort((a, b) => Number(gta.test(b.location)) - Number(gta.test(a.location)) ||
    b.posting_date.localeCompare(a.posting_date) || a.company.localeCompare(b.company))
}

const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export async function report(dir, employers, simplify, now = new Date(), request = fetch, open = false) {
  const history = join(dir, 'seen.json')
  const seen = new Set(existsSync(history) ? read(history) : [])
  const matches = await findMatches(employers, simplify, seen, now, request)
  if (!matches.length) return
  const path = join(dir, 'new-jobs.html')
  const rows = matches.map(j => '<li><a href="' + escape(j.apply_url) + '">' + escape(j.position) +
    '</a> · ' + escape(j.company) + '<br>' + escape(j.location) + ' · ' + j.posting_date + '</li>')
  writeFileSync(path + '.tmp', '<!doctype html><meta charset="utf-8"><title>Canadian new-grad tech jobs</title>' +
    '<style>body{font:18px/1.5 system-ui;margin:4rem auto;max-width:48rem;padding:1rem}li{margin:1.2rem 0}</style>' +
    '<h1>Canadian new-grad tech jobs</h1><p>' + toronto.format(now) + '</p><ul>' + rows.join('') + '</ul>')
  renameSync(path + '.tmp', path)
  if (open) execFileSync('explorer.exe', [path])
  for (const job of matches) seen.add(job.id)
  writeFileSync(history + '.tmp', JSON.stringify([...seen]))
  renameSync(history + '.tmp', history)
  return path
}

async function run() {
  const dir = join(root, 'work', 'job-watch')
  mkdirSync(dir, { recursive: true })
  const simplify = join(dir, 'simplify.json')
  const employers = join(dir, 'employers.json')
  if (!existsSync(simplify)) copyFileSync(join(root, 'data/simplify-jobs.json'), simplify)
  const env = { ...process.env, SIMPLIFY_OUTPUT: simplify, JOB_WATCH_OUTPUT: employers }
  const sync = file => execFileSync(process.execPath, ['scripts/' + file], { cwd: root, env, stdio: 'inherit' })
  let failed = false
  try { sync('sync-simplify.mjs') } catch { failed = true }
  let live = []
  try {
    sync('sync-employers.mjs')
    live = read(employers)
  } catch { failed = true }
  const path = await report(dir, live, read(simplify).jobs, new Date(), fetch, process.argv.includes('--open'))
  if (path) console.log(path)
  if (failed) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run()
