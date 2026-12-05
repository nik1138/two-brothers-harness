import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pathCrumbs, separatorFor } from '../src/fsPath.ts'

test('separatorFor: empty and POSIX paths use forward slash', () => {
  assert.equal(separatorFor(''), '/')
  assert.equal(separatorFor('/usr/local'), '/')
  assert.equal(separatorFor('relative/path'), '/')
})

test('separatorFor: Windows drive and UNC paths use backslash', () => {
  // separatorFor is a simple heuristic: backslash present -> backslash.
  assert.equal(separatorFor('C:\\foo\\bar'), '\\')
  assert.equal(separatorFor('\\\\server\\share\\dir'), '\\')
  // Forward-slash input has no backslash, so it returns '/'.
  assert.equal(separatorFor('C:/foo/bar'), '/')
})

test('pathCrumbs: empty input returns no crumbs', () => {
  assert.deepEqual(pathCrumbs(''), [])
})

test('pathCrumbs: POSIX root and nested paths', () => {
  assert.deepEqual(pathCrumbs('/'), [{ label: '/', path: '/' }])
  assert.deepEqual(pathCrumbs('/usr/local'), [
    { label: '/', path: '/' },
    { label: 'usr', path: '/usr' },
    { label: 'local', path: '/usr/local' },
  ])
})

test('pathCrumbs: Windows drive letter paths (backslash and forward slash inputs)', () => {
  assert.deepEqual(pathCrumbs('C:\\foo\\bar'), [
    { label: 'C:\\', path: 'C:\\' },
    { label: 'foo', path: 'C:\\foo' },
    { label: 'bar', path: 'C:\\foo\\bar' },
  ])
  assert.deepEqual(pathCrumbs('C:/foo/bar'), [
    { label: 'C:\\', path: 'C:\\' },
    { label: 'foo', path: 'C:\\foo' },
    { label: 'bar', path: 'C:\\foo\\bar' },
  ])
  assert.deepEqual(pathCrumbs('C:\\'), [
    { label: 'C:\\', path: 'C:\\' },
  ])
})

test('pathCrumbs: UNC paths', () => {
  assert.deepEqual(pathCrumbs('\\\\server\\share'), [
    { label: '\\\\server\\share', path: '\\\\server\\share' },
  ])
  assert.deepEqual(pathCrumbs('\\\\server\\share\\dir\\sub'), [
    { label: '\\\\server\\share', path: '\\\\server\\share' },
    { label: 'dir', path: '\\\\server\\share\\dir' },
    { label: 'sub', path: '\\\\server\\share\\dir\\sub' },
  ])
})

test('pathCrumbs: non-absolute POSIX-like fallback is single crumb', () => {
  // relative path falls through to default single crumb
  assert.deepEqual(pathCrumbs('foo/bar'), [{ label: 'foo/bar', path: 'foo/bar' }])
})
