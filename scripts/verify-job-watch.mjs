import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { report } from './job-watch.mjs'

const dir = mkdtempSync(join(tmpdir(), 'earthwork-watch-'))
const now = new Date('2026-12-28T02:00:00Z')
const job = (id, position, location = 'Toronto, ON', date = '2026-12-27') => ({
  source_id: 'ashby:test', company: 'Example & Co', priority_rank: 0, position, location,
  posting_date: date, apply_url: 'https://example.com/jobs/' + id
})
const direct = [
  job('qa', 'Junior QA Engineer', 'Calgary, AB'),
  job('bi', 'New Grad BI Analyst', 'Mississauga, ON', '2026-12-20'),
  job('expired', 'Junior Software Developer', 'Toronto, ON', '2026-12-19'),
  job('future', 'Junior ML Engineer', 'Toronto, ON', '2026-12-28'),
  job('senior', 'Senior Software Engineer'),
  job('closed', 'Junior Cloud Engineer'),
  job('missing', 'Junior Data Analyst'),
  job('redirect', 'Junior DevOps Engineer'),
  job('intern', 'Software Engineer Intern')
]
const grad = id => ({ ...job(id, 'Software Engineer'), source_id: undefined, source_label: 'New graduate' })
const simplify = [grad('unknown'), grad('dated'), grad('bi'), { ...grad('us'), priority_rank: 1 }]
const request = async url => {
  const id = url.split('/').pop()
  const metadata = id === 'dated' ? '<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-12-26"}</script>' : ''
  return {
    ok: id !== 'missing', url: id === 'redirect' ? 'https://example.com/jobs' : url,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => metadata + (id === 'closed' ? 'Job is closed' : '<button>Apply</button>')
  }
}
try {
  assert.equal(await report(dir, [], [], now, request), undefined)
  const path = await report(dir, direct, simplify, now, request)
  const html = readFileSync(path, 'utf8')
  assert.deepEqual([...html.matchAll(/jobs\/(\w+)"/g)].map(m => m[1]), ['dated', 'bi', 'qa'])
  assert.match(html, /Example &amp; Co/)
  direct[0].apply_url += '/application?utm_source=example'
  assert.equal(await report(dir, direct, simplify, now, request), undefined)
  assert.equal(readFileSync(path, 'utf8'), html)
  console.log('Verified Toronto dates, employer evidence, link checks, GTA priority, duplicates and quiet runs.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
