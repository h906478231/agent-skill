import { evaluate } from './lib/workflow-run.mjs'

const fields = ['base','old','candidate','mode','only','snapshot','model','runs','timeout','turns','dir','authorize','end','resume','reopen','report']
const options = {}
try {
  const args = process.argv.slice(2)
  while (args.length) {
    const flag = args.shift(), key = flag.slice(2), value = args.shift()
    if (!flag.startsWith('--') || !fields.includes(key) || !value?.trim() || value.startsWith('--') || Object.hasOwn(options,key)) throw Error('无效参数 '+flag)
    options[key] = ['runs','timeout','turns'].includes(key) ? Number(value) : value
  }
  const result = await evaluate(options)
  console.log(JSON.stringify(result))
  process.exitCode = result.code
} catch (error) { console.error(error.message); process.exitCode = 2 }
