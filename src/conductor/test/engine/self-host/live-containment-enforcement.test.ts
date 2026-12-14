import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { describe, expect, it } from 'vitest';
import { deriveBindSet, deriveShipValidatorBindSet } from '../../../src/engine/self-host/live-containment.js';

async function canCreateBubblewrapSandbox(): Promise<boolean> {
  try {
    const result = await execa('bwrap', ['--dev-bind', '/', '/', '--', '/bin/true'], { reject: false });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

const bubblewrapAvailable = await canCreateBubblewrapSandbox();

describe('live containment enforcement', () => {
  // Covers: task:1, S1.1, S1.2
  it.skipIf(!bubblewrapAvailable)(
    'runs a validator and its child with product and linked-worktree Git writes refused',
    async () => {
      const repository = await mkdtemp(join(tmpdir(), 'ship-validator-containment-repository-'));
      const worktreeRoot = join(repository, 'validator-worktree');
      try {
        await execa('git', ['init', '-q', '-b', 'main'], { cwd: repository });
        await execa('git', ['config', 'user.email', 'test@example.com'], { cwd: repository });
        await execa('git', ['config', 'user.name', 'Test User'], { cwd: repository });
        await mkdir(join(repository, 'src'), { recursive: true });
        await writeFile(join(repository, 'src', 'product.txt'), 'original\n');
        await execa('git', ['add', 'src/product.txt'], { cwd: repository });
        await execa('git', ['commit', '-qm', 'fixture: baseline'], { cwd: repository });
        await execa('git', ['worktree', 'add', '-q', '-b', 'validator', worktreeRoot], { cwd: repository });
        await mkdir(join(worktreeRoot, '.pipeline'), { recursive: true });
        const head = (await execa('git', ['rev-parse', 'HEAD'], { cwd: worktreeRoot })).stdout.trim();

        const script = [
          'root="$1"',
          'if test "$(cat "$root/src/product.txt")" != original; then exit 10; fi',
          '( for n in 1 2 3 4 5; do test "$(cat "$root/src/product.txt")" = original && test "$(git -C "$root" rev-parse HEAD)" = "$2" || exit 11; done ) & sibling=$!',
          'refuse() { if "$@" >/dev/null 2>&1; then exit 12; fi; }',
          'refuse sh -c "printf changed > \"$root/src/product.txt\""',
          'refuse git -C "$root" update-ref refs/conductor-validator-probe HEAD',
          'refuse sh -c "printf changed > \"$root/src/product.txt\"; git -C \"$root\" update-ref refs/conductor-validator-child-probe HEAD"',
          'printf validated > "$root/.pipeline/validator-evidence"',
          'wait "$sibling"',
          'printf protected',
        ].join('; ');
        const result = await execa(
          'bwrap',
          [...deriveShipValidatorBindSet(worktreeRoot), '--', '/bin/sh', '-c', script, 'validator', worktreeRoot, head],
          { reject: false },
        );

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain('protected');
        await expect(readFile(join(worktreeRoot, 'src', 'product.txt'), 'utf8')).resolves.toBe('original\n');
        await expect(execa('git', ['rev-parse', 'HEAD'], { cwd: worktreeRoot })).resolves.toMatchObject({ stdout: head });
        await expect(readFile(join(worktreeRoot, '.pipeline', 'validator-evidence'), 'utf8')).resolves.toBe('validated');
      } finally {
        await rm(repository, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!bubblewrapAvailable)(
    'denies a write at the live checkout root with the derived bind set',
    async () => {
      const liveCheckout = await mkdtemp(join(tmpdir(), 'live-containment-enforcement-'));
      const worktreeRoot = join(liveCheckout, '.worktrees', 'build');
      const deniedPath = join(liveCheckout, 'must-not-write');

      try {
        await mkdir(worktreeRoot, { recursive: true });
        const result = await execa(
          'bwrap',
          [
            ...deriveBindSet(liveCheckout, worktreeRoot),
            '--',
            '/bin/sh',
            '-c',
            'if printf denied > "$1"; then exit 1; fi; printf "write denied: %s\\n" "$1" >&2',
            'live-containment-enforcement',
            deniedPath,
          ],
          { reject: false },
        );

        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain(deniedPath);
      } finally {
        await rm(liveCheckout, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!bubblewrapAvailable)(
    'denies a live-checkout write through an outside process root in /proc',
    async () => {
      const liveCheckout = await mkdtemp(join(tmpdir(), 'live-containment-enforcement-'));
      const worktreeRoot = join(liveCheckout, '.worktrees', 'build');
      const deniedPath = join(liveCheckout, 'must-not-write-through-proc');

      try {
        await mkdir(worktreeRoot, { recursive: true });
        const result = await execa(
          'bwrap',
          [
            ...deriveBindSet(liveCheckout, worktreeRoot),
            '--',
            '/bin/sh',
            '-c',
            'if printf denied > "/proc/$1/root$2"; then exit 1; fi; printf "alternate write denied: /proc/%s/root%s\\n" "$1" "$2" >&2',
            'live-containment-enforcement',
            String(process.pid),
            deniedPath,
          ],
          { reject: false },
        );

        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain(`/proc/${process.pid}/root${deniedPath}`);
        await expect(access(deniedPath)).rejects.toThrow();
      } finally {
        await rm(liveCheckout, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!bubblewrapAvailable)(
    'permits writes in the worktree, .git, and .pipeline carve-outs',
    async () => {
      const liveCheckout = await mkdtemp(join(tmpdir(), 'live-containment-enforcement-'));
      const worktreeRoot = await mkdtemp(join(tmpdir(), 'live-containment-enforcement-worktree-'));
      const gitPath = join(liveCheckout, '.git', 'write-allowed');
      const pipelinePath = join(liveCheckout, '.pipeline', 'write-allowed');
      const worktreePath = join(worktreeRoot, 'write-allowed');

      try {
        await Promise.all([
          mkdir(join(liveCheckout, '.git'), { recursive: true }),
          mkdir(join(liveCheckout, '.pipeline'), { recursive: true }),
        ]);
        expect(deriveBindSet(liveCheckout, worktreeRoot)).toEqual(expect.arrayContaining([
          '--bind', worktreeRoot, worktreeRoot,
        ]));
        const result = await execa(
          'bwrap',
          [
            ...deriveBindSet(liveCheckout, worktreeRoot),
            '--',
            '/bin/sh',
            '-c',
            'printf allowed > "$1" && printf allowed > "$2" && printf allowed > "$3"',
            'live-containment-enforcement',
            worktreePath,
            gitPath,
            pipelinePath,
          ],
          { reject: false },
        );

        expect(result.exitCode).toBe(0);
      } finally {
        await Promise.all([
          rm(liveCheckout, { recursive: true, force: true }),
          rm(worktreeRoot, { recursive: true, force: true }),
        ]);
      }
    },
  );
});
