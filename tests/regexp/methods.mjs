// node tests/regexp/methods.mjs JSBENCH [seed] [count] [OTHER]: methods.js in Blood against node, or against another build.
// Against node two things are left out: V8 lets \B and (?<!) hold between the halves of a surrogate pair, and
// reads some of the flag getters less often than the standard says.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'

const [binary, seed = '1', count = '20000', other] = process.argv.slice(2)
const setup = new URL('./methods.js', import.meta.url).pathname
const dir = mkdtempSync(join(tmpdir(), 'methods-'))
let bad = 0
let total = 0
for (const [i, code] of [...Array(8).keys()].map(k => `cases(${Number(seed) * 8 + k}, ${Math.ceil(count / 8)})`).concat('tampering()').entries()) {
  const file = join(dir, i + '.js')
  writeFileSync(file, `encodeURIComponent(${code}.join('\\n').toWellFormed())`)
  const answer = (path) => decodeURIComponent(JSON.parse(execFileSync(path, ['1', file, setup], { encoding: 'utf8', maxBuffer: 1 << 29 }).split('\t')[3])).split('\n')
  const reference = () => {
    const cx = vm.createContext({})
    vm.runInContext(readFileSync(setup, 'utf8'), cx)
    return decodeURIComponent(vm.runInContext(readFileSync(file, 'utf8'), cx)).split('\n')
  }
  const got = answer(binary)
  const want = other ? answer(other) : reference()
  total += want.length
  want.forEach((line, k) => {
    if (line === got[k] || !other && /^calls |^.*(\\B|\(\?<!).*\/\w*u\w* "/.test(line)) return
    if (++bad > 20) return
    let c = 0
    while (line[c] === got[k]?.[c]) c++
    console.log(`${line.slice(0, 90)}\n  want ${line.slice(Math.max(0, c - 60), c + 60)}\n  got  ${got[k]?.slice(Math.max(0, c - 60), c + 60)}`)
  })
}
// Searches that run out of steps, in the loops that run without their calls too: with the kernels off and on they all
// have to end in the error, never in an answer or in the end of the process. No other engine has this limit.
const hard = `'x' + 'a'.repeat(60)`
for (const [name, script] of Object.entries({
  replace: `(${hard}).replace(/x|(?=(?:a|a)+b)a/g, '-')`,
  'replace in a loop': `"use strict"; const t = ['xaab-aab-aab', 'xaab-aab-aab'], n = 2; function f(s) { let v = 0; for (let i = 0; i < n; i++) v += t[i].replace(/x|(?=(?:a|a)+b)a/g, "-").charCodeAt(0 + s % 3); return v } function all() { let v = 0; for (let s = 0; s < 50; s++) v += f(s); return v } for (let j = 0; j < 40; j++) all(); t[1] = ${hard}; return all()`,
  'test in a loop': `"use strict"; const t = Array.from({ length: 400 }, (_, i) => i % 2 ? 'aab' : 'zz'), re = /(?=(?:a|a)+b)a/; let n = 400; function f() { let c = 0; for (let i = 0; i < n; i++) { if (re.test(t[i])) c += i } return c } for (let j = 0; j < 200; j++) f(); t[350] = 'a'.repeat(60); return f()`,
})) for (const mode of ['0', '1']) {
  const file = join(dir, 'hard.js')
  writeFileSync(file, `(() => { ${script.includes('return') ? script : 'return ' + script} })()`)
  let said
  try { said = execFileSync(binary, ['1', file], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, BLOOD_JS_JIT: mode } }) } catch (e) { said = `ended with ${e.status}: ${e.stderr}` }
  total++
  if (said.includes('Regular expression budget exceeded')) continue
  bad++
  console.log(`${name}, kernels ${mode}: ${said.slice(0, 160)}`)
}
console.log({ total, bad })
process.exitCode = bad ? 1 : 0
