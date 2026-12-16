#!/usr/bin/env node
// Run every test file in this directory with the bundled Node.
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const dir = __dirname
const files = fs.readdirSync(dir).filter((name) => name.endsWith('.test.cjs')).sort()
let failed = 0

for (const file of files) {
  process.stdout.write(`\n=== ${file} ===\n`)
  const result = spawnSync(process.execPath, [path.join(dir, file)], { stdio: 'inherit' })
  if (result.status !== 0) failed += 1
}

process.stdout.write(`\n${files.length - failed}/${files.length} test files passed\n`)
process.exitCode = failed === 0 ? 0 : 1
