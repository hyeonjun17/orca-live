#!/usr/bin/env node
// Builds the Linux x64 server template Orca Live installs on a workstation, from any desktop OS and
// without Docker. The server is Bun's baseline x64 build (no AVX2 needed) for glibc and for musl;
// its helpers are static, so they run whatever the distribution.
// Needs zig, and cargo with the x86_64-unknown-linux-musl target of native/rust-toolchain.toml.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import glibcVerification from '../../native-build/linux/verify-linux-glibc-floor.cjs'

const ROOT = resolve(import.meta.dirname, '../../../..')
const TARGETS = ['linux-x64-glibc', 'linux-x64-musl']
const HELPERS_DIR = join(ROOT, 'out', 'live-linux-helpers')
const RUST_TRIPLE = 'x86_64-unknown-linux-musl'
const RUST_HELPERS = ['orca-terminal-host', 'orca-sidecar']
const C_HELPERS = {
  'journal-file-lock': 'native/journal-file-lock/main.c',
  'orca-provider-exec': 'native/provider-exec/provider-exec.c',
  'orca-worktree-cow-clone': 'native/worktree-cow-clone/main.c'
}

function run(program, args, env = {}) {
  const { status, error } = spawnSync(program, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: 'inherit'
  })
  if (status !== 0) {
    throw new Error(`${program} ${args[0]} failed`, { cause: error })
  }
}

function buildRustHelper(name, output) {
  const crate = join(ROOT, 'native', name)
  const targetDir = join(crate, 'target')
  const manifest = join(crate, 'Cargo.toml')
  const { status, error } = spawnSync(
    'cargo',
    ['build', '--release', '--locked', '--target', RUST_TRIPLE, '--target-dir', targetDir],
    {
      // cargo reads the pinned toolchain from the crate's folder.
      cwd: crate,
      env: {
        ...process.env,
        CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER: 'rust-lld',
        RUSTFLAGS: '-C target-feature=+crt-static -C link-self-contained=yes'
      },
      stdio: 'inherit'
    }
  )
  if (status !== 0) {
    throw new Error(`cargo could not build ${manifest}`, { cause: error })
  }
  copyFileSync(join(targetDir, RUST_TRIPLE, 'release', name), output)
}

function buildCHelper(source, output) {
  run('zig', [
    'cc',
    '-target',
    'x86_64-linux-musl',
    // The oldest x64 Intel and AMD processors.
    '-mcpu=x86_64',
    '-std=c11',
    // glibc brings PATH_MAX in through other headers; musl needs its own, with the sources' feature macro.
    '-D_GNU_SOURCE=',
    '-include',
    'limits.h',
    '-O2',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-fstack-protector-strong',
    '-pthread',
    '-static',
    '-s',
    join(ROOT, source),
    '-o',
    output
  ])
}

rmSync(HELPERS_DIR, { recursive: true, force: true })
const [first, ...others] = TARGETS.map((target) => join(HELPERS_DIR, target))
for (const dir of [first, ...others]) {
  mkdirSync(dir, { recursive: true })
}
for (const name of RUST_HELPERS) {
  buildRustHelper(name, join(first, name))
}
for (const [name, source] of Object.entries(C_HELPERS)) {
  buildCHelper(source, join(first, name))
}
// Upstream checks this only on Linux, where it builds; a static helper needs no glibc at all.
glibcVerification.verifyLinuxGlibcFloor(first, {
  targetArch: 'x64',
  glibcFloor: glibcVerification.COMPAT_SLOT_GLIBC_FLOOR
})
for (const dir of others) {
  for (const name of [...RUST_HELPERS, ...Object.keys(C_HELPERS)]) {
    copyFileSync(join(first, name), join(dir, name))
  }
}
run(
  process.execPath,
  [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    join(import.meta.dirname, 'build-orcad-template.mjs'),
    '--standalone-bun',
    '--targets',
    TARGETS.join(',')
  ],
  {
    ORCAD_RUST_BIN_DIR: HELPERS_DIR,
    // Direct Node launches don't inherit pnpm's PATH. Use the same Bun as the desktop build.
    ORCAD_BUN_EXECUTABLE:
      process.env.ORCAD_BUN_EXECUTABLE || join(ROOT, 'node_modules', '.bin', 'bun')
  }
)
