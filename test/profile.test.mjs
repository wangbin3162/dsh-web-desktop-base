import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureProfile, readBrandSettings, writeBrandSettings } from '../src/main/profile.js'

function withTempDirs(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-profile-test-'))
  try {
    const dshHome = path.join(tmp, 'dsh-home')
    const pluginDir = path.join(tmp, 'plugins', 'open-browser')
    const brandPluginDir = path.join(tmp, 'plugins', 'brand')
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.mkdirSync(brandPluginDir, { recursive: true })
    fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ name: '@local/open-browser', version: '0.1.0' }))
    fs.writeFileSync(path.join(brandPluginDir, 'package.json'), JSON.stringify({ name: '@local/brand', version: '0.1.0' }))
    fs.writeFileSync(path.join(brandPluginDir, 'cordis.patch.yml'), '[]\n')
    fn({ dshHome, pluginDir, brandPluginDir })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

test('ensureProfile defaults brand-ui.patch.yml to enabled and persists toggles', () => {
  withTempDirs(({ dshHome, pluginDir, brandPluginDir }) => {
    const res = ensureProfile({
      dshHome,
      profileName: 'dsh-desktop',
      pluginDir,
      brandPluginDir,
    })

    assert.equal(res.profile, 'dsh-desktop')
    assert.deepEqual(res.patchFiles, [
      path.join(brandPluginDir, 'cordis.patch.yml'),
      path.join(res.profileDir, 'brand-ui.patch.yml'),
    ])
    const defaultPatch = fs.readFileSync(path.join(res.profileDir, 'brand-ui.patch.yml'), 'utf8')
    assert.match(defaultPatch, /id: ui-agent-preset\n\s+disabled: false/)
    assert.match(defaultPatch, /id: ui-schedule\n\s+disabled: false/)
    assert.match(defaultPatch, /id: ui-plugin-manager\n\s+disabled: false/)

    const userPatchPath = path.join(res.profileDir, 'cordis.patch.yml')
    const seededUserPatch = fs.readFileSync(userPatchPath, 'utf8')
    assert.match(seededUserPatch, /id: ui-chat\n\s+name: "@deepseek-ai\/dsh-client-ui-chat"\n\s+config:\n\s+transcriptView: standard/)

    // Re-running ensureProfile must not overwrite user choices in cordis.patch.yml.
    const customUserPatch = seededUserPatch.replace('transcriptView: standard', 'transcriptView: detailed')
    fs.writeFileSync(userPatchPath, customUserPatch, 'utf8')
    ensureProfile({
      dshHome,
      profileName: 'dsh-desktop',
      pluginDir,
      brandPluginDir,
    })
    assert.equal(fs.readFileSync(userPatchPath, 'utf8'), customUserPatch)

    const updated = writeBrandSettings(dshHome, {
      showAgentPresets: false,
      showSchedules: false,
      showSidebarPlugins: false,
      showNewSession: false,
    })
    assert.deepEqual(updated, readBrandSettings(dshHome))
    ensureProfile({
      dshHome,
      profileName: 'dsh-desktop',
      pluginDir,
      brandPluginDir,
    })
    const updatedPatch = fs.readFileSync(path.join(res.profileDir, 'brand-ui.patch.yml'), 'utf8')
    assert.match(updatedPatch, /id: ui-agent-preset\n\s+disabled: true/)
    assert.match(updatedPatch, /id: ui-schedule\n\s+disabled: true/)
    assert.match(updatedPatch, /id: ui-plugin-manager\n\s+disabled: true/)

    const pkg = JSON.parse(fs.readFileSync(path.join(res.profileDir, 'package.json'), 'utf8'))
    assert.ok(pkg.dsh.profile.bundles.includes('@local/open-browser'))
    assert.ok(!pkg.dsh.profile.bundles.includes('@local/brand'))

    // Re-running ensureProfile must preserve files inside linked plugin directories.
    assert.equal(fs.existsSync(path.join(pluginDir, 'package.json')), true)
    assert.equal(fs.existsSync(path.join(brandPluginDir, 'cordis.patch.yml')), true)
  })
})
