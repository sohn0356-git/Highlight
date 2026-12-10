import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { hasPublishedQT, parseDurannoHTML, updateQT, validateDate } from './fetch-daily-qt.mjs'
import { koreanDate, requestPath, resolveRecoveryDate } from './resolve-daily-qt-recovery.mjs'

const day = '2026-12-11'
const now = () => new Date('2026-12-10T18:35:00Z')
const nextDay = () => new Date('2026-12-11T15:00:00Z')
const qt = (ref, rows, date = day) => `
<script>var qtDate='${date}';</script>
<h1>생명의 삶</h1><h1><span>${ref}</span><em>오늘 제목</em></h1>
<div class="bible"><table>${rows.map(([n, text]) => `<tr><th>${n}</th><td>${text}</td></tr>`).join('')}</table></div>
<div class="helper box">묵상 도우미 참고 문장</div><div class="helper box matop">오늘의 기도 기도</div>
<div class="song box">오늘의 찬송 찬송</div><div>역본 선택</div>`
const rows = [[1, '첫째 절'], [2, '둘째 절']]
const html = qt('고린도후서 11 : 1~2', rows)
const stored = { date: day, passage: '고린도후서 11:1~2', content: '이미 반영된 한국어 본문' }

assert.equal(koreanDate(new Date('2026-12-10T14:59:59Z')), '2026-12-10')
assert.equal(koreanDate(new Date('2026-12-10T15:00:00Z')), day)
assert.throws(() => validateDate('2026-11-31'), /Invalid QT calendar date/)
assert.equal(parseDurannoHTML(html, day).content, '1 첫째 절\n2 둘째 절')
assert.equal(parseDurannoHTML(qt('고린도후서 11:33–12:2', [[33,'끝 절'], ...rows]), day).content, '33 끝 절\n1 첫째 절\n2 둘째 절')
assert.equal(parseDurannoHTML(qt('고린도후서 11:2', [rows[1]]), day).content, '2 둘째 절')
assert.throws(() => parseDurannoHTML(qt('고린도후서 11:1–2', rows, '2026-12-10'), day), /source returned/)
assert.throws(() => parseDurannoHTML(html.replace('var qtDate', 'var unrelated'), day), /no date/)
assert.throws(() => parseDurannoHTML(html.replace('class="bible"', 'class="footnote"'), day), /Missing Korean QT verses/)
assert.throws(() => parseDurannoHTML(qt('고린도후서 11:1–3', rows), day), /Incomplete/)
assert.throws(() => parseDurannoHTML(qt('고린도후서 11:1–2', [[1, '첫째 절'], [2, '']]), day), /invalid Korean/)
assert.equal(hasPublishedQT(stored, day), true)
assert.equal(hasPublishedQT({ ...stored, content: '' }, day), false)
assert.equal(hasPublishedQT(stored, '2026-12-12'), false)

const writes = []
const store = async (...args) => { writes.push(args); return 'inserted' }
const absent = async () => null
const fetchSource = async () => html
assert.equal((await updateQT({ date: day, recoveryOnly: true, now, read: absent, fetchSource, store })).action, 'inserted')
assert.equal(writes[0][0].content, '1 첫째 절\n2 둘째 절')
assert.equal(writes[0][1], day)
assert.equal(writes[0][3], true)
const never = async () => assert.fail('Recovery must not fetch or write an existing verse')
assert.equal((await updateQT({ date: day, recoveryOnly: true, now, read: async () => stored, fetchSource: never, store: never })).action, 'already published')
let count = 0
assert.equal((await updateQT({ date: day, recoveryOnly: true, now, read: async () => ++count === 2 ? stored : null, fetchSource, store: never })).action, 'already published')
await assert.rejects(updateQT({ date: day, recoveryOnly: true, now: nextDay, read: never, store: never }), /current KST date/)
let readClock = 0
await assert.rejects(updateQT({ date: day, recoveryOnly: true, now: () => ++readClock >= 2 ? nextDay() : now(), read: absent, fetchSource, store: never }), /current KST date/)
await assert.rejects(updateQT({ date: day, recoveryOnly: true, now, read: absent, fetchSource: async () => html.replace('2026-12-11', '2026-12-10'), store: never }), /source returned/)
assert.equal(writes.length, 1)

const event = { ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40) }
const git = (change, date = day) => args => args[0] === 'diff' ? change : JSON.stringify({ date })
const resolve = (readGit, time = now()) => resolveRecoveryDate({ eventName: 'push', event, now: time, readGit })
assert.equal(resolve(git(`A\t${requestPath}`)), day)
assert.equal(resolve(git(`M\t${requestPath}`)), day)
assert.equal(resolve(git('')), '')
assert.throws(() => resolve(git(`M\t${requestPath}`, '2026-12-10')), /current KST date/)
assert.throws(() => resolve(git(`A\t${requestPath}`), nextDay()), /current KST date/)
assert.throws(() => resolve(git(`D\t${requestPath}`)), /Unexpected daily scripture recovery/)

const root = new URL('../.github/workflows/', import.meta.url)
const wf = await readFile(new URL('daily-qt.yml', root), 'utf8')
assert.deepEqual([...wf.matchAll(/cron: '([^']+)'/g)].map(match => match[1]), ['30 14 * * *','00 15 * * *','10 15 * * *'])
assert.ok(wf.includes(`- '${requestPath}'`))
assert.ok(wf.includes('QT_RECOVERY_ONLY:'))
assert.ok(wf.includes('group: highlight-daily-qt'))
for (const file of ['deploy.yml', 'validate.yml']) {
  const text = await readFile(new URL(file, root), 'utf8')
  assert.ok(text.includes(`paths-ignore:\n      - '${requestPath}'`))
}
console.log('Highlight QT: KST date, strict dated source, complete verses, existing and race protection, and push routing passed.')
