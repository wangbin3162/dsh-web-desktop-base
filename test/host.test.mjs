import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDshWebUrl, stripAnsi } from '../src/main/host.js'

test('parseDshWebUrl matches the dsh web startup line with token', () => {
  const line = 'dsh web: http://127.0.0.1:63076/?token=abc123'
  assert.equal(parseDshWebUrl(line), 'http://127.0.0.1:63076/?token=abc123')
})

test('parseDshWebUrl rejects non-loopback URLs', () => {
  assert.equal(parseDshWebUrl('dsh web: http://192.168.1.2:63076/?token=abc'), null)
  assert.equal(parseDshWebUrl('other: http://127.0.0.1:1234/'), null)
})

test('parseDshWebUrl tolerates ANSI color codes and CRLF', () => {
  const line = '\u001b[32mdsh web: http://127.0.0.1:63076/?token=abc\u001b[0m\r'
  assert.equal(parseDshWebUrl(line), 'http://127.0.0.1:63076/?token=abc')
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m'), 'red')
})
