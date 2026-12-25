#!/usr/bin/env node
import { command } from './command.js'
import { BotError } from './errors.js'
try {
  await command(process.argv.slice(2))
} catch (error) {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined
  const message =
    error instanceof BotError
      ? error.message
      : code === 'EEXIST'
        ? 'Journal locked'
        : code === 'ENOENT'
          ? 'File unavailable'
          : 'Operation failed. Inspect the journal before retrying.'
  console.error(message)
  process.exitCode = 1
}
