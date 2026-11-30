/**
 * The names the updater's manifest is built from.
 *
 * A package whose name is not recognised is not an error anywhere — it is a
 * platform that is quietly never offered an update, which is how Windows came
 * to be missing from a release that had the installer attached to it. The
 * fixtures here are the names the bundler actually wrote for 0.2.1.
 */

import { describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM helper shared with the build scripts
import { platformsFor, preferred, releaseName } from '../scripts/lib/update-artifacts.mjs'

describe('platformsFor', () => {
  it('matches the Windows installer Tauri 2 signs', () => {
    // Tauri 1 zipped this into -setup.nsis.zip. Tauri 2 signs the installer
    // itself, so a matcher that only knew the zip found nothing at all.
    expect(platformsFor('VideoFileFixer_0.2.1_x64-setup.exe')).toEqual(['windows-x86_64'])
    expect(platformsFor('VideoFileFixer_0.2.1_x64_en-US.msi')).toEqual(['windows-x86_64'])
  })

  it('still matches what Tauri 1 produced', () => {
    expect(platformsFor('VideoFileFixer_0.2.1_x64-setup.nsis.zip')).toEqual(['windows-x86_64'])
    expect(platformsFor('VideoFileFixer_0.2.1_x64_en-US.msi.zip')).toEqual(['windows-x86_64'])
  })

  it('tells the two Macs apart', () => {
    expect(platformsFor('VideoFileFixer_0.2.1_aarch64.app.tar.gz')).toEqual(['darwin-aarch64'])
    expect(platformsFor('VideoFileFixer_0.2.1_x64.app.tar.gz')).toEqual(['darwin-x86_64'])
  })

  it('covers both Macs from a universal build', () => {
    expect(platformsFor('VideoFileFixer_0.2.1_universal.app.tar.gz')).toEqual([
      'darwin-aarch64',
      'darwin-x86_64'
    ])
  })

  it('matches the Linux update package', () => {
    expect(platformsFor('videofilefixer_0.2.1_amd64.AppImage.tar.gz')).toEqual(['linux-x86_64'])
  })

  it('ignores what people download rather than update from', () => {
    // A DMG is an installer, not an update package: listing one would point
    // the updater at something it cannot apply.
    expect(platformsFor('VideoFileFixer_0.2.1_aarch64.dmg')).toEqual([])
    expect(platformsFor('latest.json')).toEqual([])
    expect(platformsFor('VideoFileFixer_0.2.1_x64.app.tar.gz.sig')).toEqual([])
  })
})

describe('preferred', () => {
  it('takes the first candidate when there is nothing yet', () => {
    expect(preferred(undefined, 'VideoFileFixer_0.2.1_x64_en-US.msi')).toBe(true)
  })

  it('replaces an MSI with the NSIS installer', () => {
    // NSIS is what Video File Fixer ships, whichever order the directory listed.
    expect(preferred('VideoFileFixer_0.2.1_x64_en-US.msi', 'VideoFileFixer_0.2.1_x64-setup.exe')).toBe(true)
  })

  it('keeps the NSIS installer when an MSI turns up after it', () => {
    expect(preferred('VideoFileFixer_0.2.1_x64-setup.exe', 'VideoFileFixer_0.2.1_x64_en-US.msi')).toBe(false)
  })
})

describe('releaseName', () => {
  it('takes the spaces out, because GitHub will not keep them', () => {
    // The product name has spaces and the bundler writes them into the
    // filename. An asset uploaded with a space is stored with a period
    // instead, while the manifest is built from the local name — so a space
    // left here is an update URL pointing at a name that was never stored.
    expect(releaseName('/build/Video File Fixer_0.3.14_x64-setup.exe', '0.3.14', 'x64')).toBe(
      'VideoFileFixer_0.3.14_x64-setup.exe'
    )
    expect(releaseName('/build/Video File Fixer_0.3.14_x64_en-US.msi', '0.3.14', 'x64')).toBe(
      'VideoFileFixer_0.3.14_x64_en-US.msi'
    )
  })

  it('puts the version and architecture into the macOS update package', () => {
    // The bundler names it after the app alone, so two architectures
    // collected in turn would overwrite one another and every Mac would be
    // offered whichever was built last.
    expect(releaseName('/build/Video File Fixer.app.tar.gz', '0.3.14', 'aarch64')).toBe(
      'VideoFileFixer_0.3.14_aarch64.app.tar.gz'
    )
    expect(releaseName('/build/Video File Fixer.app.tar.gz', '0.3.14', 'x64')).toBe(
      'VideoFileFixer_0.3.14_x64.app.tar.gz'
    )
  })

  it('keeps the signature beside the package it signs', () => {
    const name = releaseName('/build/Video File Fixer.app.tar.gz.sig', '0.3.14', 'aarch64')
    expect(name).toBe('VideoFileFixer_0.3.14_aarch64.app.tar.gz.sig')
    // The manifest looks for `<package>.sig`, so the two must agree exactly.
    expect(name).toBe(`${releaseName('/build/Video File Fixer.app.tar.gz', '0.3.14', 'aarch64')}.sig`)
  })

  it('leaves a name alone when there is no architecture to add', () => {
    expect(releaseName('/build/Video File Fixer_0.3.14_aarch64.dmg', '0.3.14', undefined)).toBe(
      'VideoFileFixer_0.3.14_aarch64.dmg'
    )
  })

  it('produces names the platform matcher still recognises', () => {
    // The two have to agree or the manifest silently loses a platform.
    expect(platformsFor(releaseName('/b/Video File Fixer.app.tar.gz', '0.3.14', 'aarch64'))).toEqual([
      'darwin-aarch64'
    ])
    expect(platformsFor(releaseName('/b/Video File Fixer_0.3.14_x64-setup.exe', '0.3.14', 'x64'))).toEqual([
      'windows-x86_64'
    ])
  })
})
