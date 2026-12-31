/**
 * Canonical release target matrix matching scripts/install.sh and
 * tests/phase13n-j-release.test.mjs.
 */
export const TARGETS = Object.freeze({
  'android-armv7': Object.freeze({
    platform: 'android',
    arch: 'arm',
    abi: 'armeabi-v7a',
    triple: 'armv7a-linux-androideabi',
    libc: 'bionic',
    description: 'Termux / Android 32-bit ARMv7',
  }),
  'android-arm64': Object.freeze({
    platform: 'android',
    arch: 'arm64',
    abi: 'arm64-v8a',
    triple: 'aarch64-linux-android',
    libc: 'bionic',
    description: 'Termux / Android 64-bit ARM64',
  }),
  'android-x64': Object.freeze({
    platform: 'android',
    arch: 'x64',
    abi: 'x86_64',
    triple: 'x86_64-linux-android',
    libc: 'bionic',
    description: 'Android x86_64',
  }),
  'android-x86': Object.freeze({
    platform: 'android',
    arch: 'ia32',
    abi: 'x86',
    triple: 'i686-linux-android',
    libc: 'bionic',
    description: 'Android x86',
  }),
  'linux-armv7': Object.freeze({
    platform: 'linux',
    arch: 'arm',
    abi: 'armv7l',
    triple: 'armv7l-unknown-linux-gnueabihf',
    libc: 'glibc',
    description: 'Linux 32-bit ARMv7',
  }),
  'linux-arm64': Object.freeze({
    platform: 'linux',
    arch: 'arm64',
    abi: 'aarch64',
    triple: 'aarch64-unknown-linux-gnu',
    libc: 'glibc',
    description: 'Linux 64-bit ARM64',
  }),
  'linux-x64': Object.freeze({
    platform: 'linux',
    arch: 'x64',
    abi: 'x86_64',
    triple: 'x86_64-unknown-linux-gnu',
    libc: 'glibc',
    description: 'Linux 64-bit x86_64',
  }),
})

export function currentTarget(
  env = process.env,
  platform = process.platform,
  arch = process.arch,
) {
  const forced = env?.TERMAGENT_TARGET?.trim()
  if (forced) {
    if (!(forced in TARGETS)) {
      throw new Error(`Unsupported TERMAGENT_TARGET: ${forced}`)
    }
    return forced
  }

  const normalizedPlatform = platform === 'android' || env?.TERMUX_VERSION ? 'android' : platform
  if (normalizedPlatform === 'android') {
    if (arch === 'arm' || arch === 'armv7l' || arch === 'armv8l') return 'android-armv7'
    if (arch === 'arm64' || arch === 'aarch64') return 'android-arm64'
    if (arch === 'x64' || arch === 'x86_64') return 'android-x64'
    if (arch === 'ia32' || arch === 'x86' || arch === 'i686' || arch === 'i386') return 'android-x86'
  }
  if (normalizedPlatform === 'linux') {
    if (arch === 'arm' || arch === 'armv7l' || arch === 'armv8l') return 'linux-armv7'
    if (arch === 'arm64' || arch === 'aarch64') return 'linux-arm64'
    if (arch === 'x64' || arch === 'x86_64') return 'linux-x64'
  }
  throw new Error(`Unsupported release target platform/arch: ${platform}/${arch}`)
}
