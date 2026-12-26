import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureProfile, readBrandSettings, writeBrandSettings } from '../src/main/profile.js'
import { loadBuiltinState } from '../src/main/plugin-manager.js'

function withTempDirs(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-profile-test-'))
  try {
    const dshHome = path.join(tmp, 'dsh-home')
    const pluginsRoot = path.join(tmp, 'runtime-plugins')
    const brandPluginDir = path.join(tmp, 'core', 'brand')
    const alphaDir = path.join(tmp, 'extensions', 'alpha')
    const betaDir = path.join(tmp, 'extensions', 'beta')
    const gammaDir = path.join(tmp, 'business', 'gamma')
    for (const dir of [brandPluginDir, alphaDir, betaDir, gammaDir]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    const activePlugins = [
      { id: 'alpha', packageName: '@local/alpha', dir: alphaDir, required: false },
      { id: 'beta', packageName: '@local/beta', dir: betaDir, required: false },
      { id: 'gamma', packageName: '@local/gamma', dir: gammaDir, required: true },
    ]
    fn({ dshHome, pluginsRoot, brandPluginDir, alphaDir, betaDir, gammaDir, activePlugins })
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

test('ensureProfile mounts activePlugins, keeps @local/brand patch-only, and preserves user cordis.patch.yml', () => {
  withTempDirs(({ dshHome, pluginsRoot, brandPluginDir, activePlugins }) => {
    const res = ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })

    assert.equal(res.profile, 'test-profile')
    assert.deepEqual(res.patchFiles, [
      path.join(brandPluginDir, 'cordis.patch.yml'),
      path.join(res.profileDir, 'brand-ui.patch.yml'),
    ])
    const defaultPatch = fs.readFileSync(path.join(res.profileDir, 'brand-ui.patch.yml'), 'utf8')
    assert.match(defaultPatch, /id: ui-agent-preset\n\s+disabled: true/)
    assert.match(defaultPatch, /id: ui-schedule\n\s+disabled: true/)
    assert.match(defaultPatch, /id: ui-plugin-manager\n\s+disabled: true/)

    const userPatchPath = path.join(res.profileDir, 'cordis.patch.yml')
    const seededUserPatch = fs.readFileSync(userPatchPath, 'utf8')
    assert.match(seededUserPatch, /id: ui-chat\n\s+name: "@deepseek-ai\/dsh-client-ui-chat"\n\s+config:\n\s+transcriptView: standard/)

    // Re-running ensureProfile must not overwrite user choices in cordis.patch.yml.
    const customUserPatch = seededUserPatch.replace('transcriptView: standard', 'transcriptView: detailed')
    fs.writeFileSync(userPatchPath, customUserPatch, 'utf8')
    ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })
    assert.equal(fs.readFileSync(userPatchPath, 'utf8'), customUserPatch)

    const updated = writeBrandSettings(dshHome, {
      showAgentPresets: true,
      showSchedules: true,
      showSidebarPlugins: true,
      showNewSession: true,
    })
    assert.deepEqual(updated, readBrandSettings(dshHome))
    ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })
    const updatedPatch = fs.readFileSync(path.join(res.profileDir, 'brand-ui.patch.yml'), 'utf8')
    assert.match(updatedPatch, /id: ui-agent-preset\n\s+disabled: false/)
    assert.match(updatedPatch, /id: ui-schedule\n\s+disabled: false/)
    assert.match(updatedPatch, /id: ui-plugin-manager\n\s+disabled: false/)

    const pkg = JSON.parse(fs.readFileSync(path.join(res.profileDir, 'package.json'), 'utf8'))
    for (const p of activePlugins) {
      assert.ok(pkg.dsh.profile.bundles.includes(p.packageName))
      assert.ok(pkg.dependencies[p.packageName])
      assert.ok(fs.lstatSync(path.join(res.profileDir, 'node_modules', '@local', p.id)).isSymbolicLink())
    }
    assert.ok(!pkg.dsh.profile.bundles.includes('@local/brand'))
    assert.equal(pkg.dependencies['@local/brand'], undefined)
    assert.ok(fs.lstatSync(path.join(res.profileDir, 'node_modules', '@local', 'brand')).isSymbolicLink())

    const state = loadBuiltinState(pluginsRoot)
    assert.equal(state.alpha.enabled, true)
    assert.equal(state.beta.enabled, true)
    assert.equal(state.gamma.enabled, true)
  })
})

test('ensureProfile persists disabled/uninstalled state and forces required plugins enabled', () => {
  withTempDirs(({ dshHome, pluginsRoot, brandPluginDir, activePlugins }) => {
    const res = ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })

    const pkgPath = path.join(res.profileDir, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    // Simulate user disabling alpha and uninstalling beta (removed from both bundles and dependencies),
    // and mistakenly removing required gamma from bundles.
    pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter(
      (b) => b !== '@local/alpha' && b !== '@local/beta' && b !== '@local/gamma',
    )
    delete pkg.dependencies['@local/beta']
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')

    ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })

    const afterPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    // alpha & beta stay disabled (not resurrected into bundles), but link: dependencies & symlinks are restored
    assert.equal(afterPkg.dsh.profile.bundles.includes('@local/alpha'), false)
    assert.equal(afterPkg.dsh.profile.bundles.includes('@local/beta'), false)
    assert.ok(afterPkg.dependencies['@local/alpha'])
    assert.ok(afterPkg.dependencies['@local/beta'])
    assert.ok(fs.lstatSync(path.join(res.profileDir, 'node_modules', '@local', 'beta')).isSymbolicLink())

    // required gamma MUST be forced back into bundles
    assert.equal(afterPkg.dsh.profile.bundles.includes('@local/gamma'), true)

    const state = loadBuiltinState(pluginsRoot)
    assert.equal(state.alpha.enabled, false)
    assert.equal(state.beta.enabled, false)
    assert.equal(state.gamma.enabled, true)
  })
})

test('ensureProfile preserves target plugin files when relinking and cleans up legacy @local/open-browser', () => {
  withTempDirs(({ dshHome, pluginsRoot, brandPluginDir, gammaDir, activePlugins }) => {
    const brandPatchFile = path.join(brandPluginDir, 'cordis.patch.yml')
    const gammaPkgFile = path.join(gammaDir, 'package.json')
    fs.writeFileSync(brandPatchFile, '[]\n', 'utf8')
    fs.writeFileSync(gammaPkgFile, '{"name":"@local/gamma","version":"1.0.0"}\n', 'utf8')

    const res = ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })

    // Simulate a legacy open-browser symlink pointing to a real directory.
    const legacyDir = path.join(dshHome, 'legacy-open-browser')
    fs.mkdirSync(legacyDir, { recursive: true })
    const legacyFile = path.join(legacyDir, 'package.json')
    fs.writeFileSync(legacyFile, '{"name":"@local/open-browser"}\n', 'utf8')
    fs.symlinkSync(legacyDir, path.join(res.profileDir, 'node_modules', '@local', 'open-browser'), process.platform === 'win32' ? 'junction' : 'dir')

    ensureProfile({
      dshHome,
      profileName: 'test-profile',
      activePlugins,
      pluginsRoot,
      brandPluginDir,
    })

    assert.equal(fs.existsSync(brandPatchFile), true)
    assert.equal(fs.existsSync(gammaPkgFile), true)
    assert.equal(fs.existsSync(legacyFile), true)
    assert.equal(fs.existsSync(path.join(res.profileDir, 'node_modules', '@local', 'open-browser')), false)
  })
})
